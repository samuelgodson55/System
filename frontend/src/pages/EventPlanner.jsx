import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Calculator, ClipboardCheck, Copy, Mail, Plus, X, Info, Users, Save, Trash2, Moon, RotateCcw, Package } from 'lucide-react'
import { useInventory } from '../context/InventoryContext'
import { useAuth } from '../context/AuthContext'
import { usePermissions } from '../hooks/usePermissions'
import { api } from '../utils/api'
import { toast } from '../utils/toast'
import { formatDate } from '../utils/format'
import DateInput from '../components/DateInput'
import EventLocations from '../components/planner/EventLocations'
import CleaningDeployment from '../components/planner/CleaningDeployment'
import CleaningPlanEditor from '../components/planner/CleaningPlanEditor'
import { breakdownLines, cleanersFor, venueFromLocations } from '../utils/cleaningPlan'
import { takeHandoff } from '../utils/activationSheet'
import { baseAbbr, fmtQty } from '../utils/units'
import {
  CREW_FIELDS,
  PHASES,
  buildEmail,
  consumableHint,
  accuracyLine,
  clockHours,
  emptyPhase,
  hoursLabel,
  phaseHours,
  phaseProblem,
  suggestPhase,
  copyRich,
  copyText,
  mailtoLink,
  roundUpQty,
  stockCheck,
  shortageText,
  eventsMissingNumbers,
  technicalTotal,
  toCount,
} from '../utils/eventPlanner'

/**
 * Event Planner (beta). An indicative predictor: expected attendance x what past events used per guest.
 * It only READS stock history; the one thing it saves is attendance / crew numbers on an event.
 */

const CONFIDENCE = {
  good: { label: 'Good basis', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  fair: { label: 'Fair basis', cls: 'bg-amber-50 text-amber-700 ring-amber-200' },
  low: { label: 'Thin basis', cls: 'bg-amber-50 text-amber-700 ring-amber-200' },
  none: { label: 'No history yet', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
}

const emptyCrew = () => Object.fromEntries(CREW_FIELDS.map((f) => [f.key, '']))
let lineSeq = 0
const nextKey = () => `l${++lineSeq}`
const numInput = (v) => (v === '' ? '' : String(Math.max(0, Math.trunc(Number(v) || 0))))

function Confidence({ basis, label }) {
  const c = CONFIDENCE[basis?.confidence || 'none']
  const where = basis?.scope === 'location' ? (basis.similar ? 'similar location' : 'same location') : 'all locations'
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ${c.cls}`}>
      {label}: {c.label}
      {basis?.events > 0 && <span className="font-normal opacity-80">· {basis.events} event{basis.events === 1 ? '' : 's'}, {where}</span>}
    </span>
  )
}

const emptyPhases = () => ({ setup: emptyPhase(), teardown: emptyPhase() })
const emptyPhaseCrews = () => ({ setup: emptyCrew(), teardown: emptyCrew() })

/** Phases + crews of a saved record -> the screen's editable shape. A phase is "on" when anything was recorded for it. */
function phasesFromRecord(rec) {
  const phases = emptyPhases()
  const crews = emptyPhaseCrews()
  for (const { key } of PHASES) {
    const p = rec?.phases?.[key]
    if (!p) continue
    phases[key] = {
      on: true,
      startDate: p.startDate || '',
      startTime: p.startTime || '',
      endDate: p.endDate || '',
      endTime: p.endTime || '',
    }
    for (const k of Object.keys(crews[key])) if (p.crew?.[k] !== undefined && p.crew[k] !== null) crews[key][k] = String(p.crew[k])
  }
  return { phases, crews }
}

/** The screen's phases -> what the API stores (only phases that are switched on). */
function phasesPayload(phases, crews) {
  const out = {}
  for (const { key } of PHASES) {
    const p = phases[key]
    if (!p?.on) continue
    out[key] = { startDate: p.startDate, startTime: p.startTime, endDate: p.endDate, endTime: p.endTime, crew: crews[key] }
  }
  return Object.keys(out).length ? out : null
}

/** Editable consumable lines (quantity + description) used for the event day and for each phase. */
function ConsumableLines({ lines, setLines, emptyText, stock = null }) {
  const upd = (key, patch) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)))
  return (
    <div>
      {lines.length === 0 && <p className="mb-2 text-sm text-slate-500">{emptyText}</p>}
      <ul className="space-y-2">
        {lines.map((l) => (
          <li key={l.key} className="rounded-lg border border-slate-200 bg-white p-2">
            <div className="flex items-center gap-2">
              <input type="number" inputMode="decimal" min="0" aria-label="Quantity" className="input w-24 shrink-0" value={l.qty} onChange={(e) => upd(l.key, { qty: e.target.value })} />
              <input aria-label="Description" className="input" value={l.desc} onChange={(e) => upd(l.key, { desc: e.target.value })} placeholder="e.g. bags of tissue paper" />
              <button aria-label="Remove line" className="btn-ghost shrink-0 px-2" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}><X className="h-4 w-4" /></button>
            </div>
            {l.hint && <p className="mt-1 pl-1 text-xs text-slate-400">{l.hint}</p>}
            {stock?.get(l.itemId)?.status === 'short' && (
              <p className="mt-0.5 pl-1 text-xs font-medium text-red-600">
                Short: {fmtQty(stock.get(l.itemId).available)} in stock, {fmtQty(stock.get(l.itemId).needed)} needed in total, so {fmtQty(stock.get(l.itemId).short)} more to order
              </p>
            )}
            {stock?.get(l.itemId)?.status === 'ok' && <p className="mt-0.5 pl-1 text-xs text-emerald-700">In stock: {fmtQty(stock.get(l.itemId).available)}</p>}
          </li>
        ))}
      </ul>
      <button className="btn-secondary mt-2" onClick={() => setLines((ls) => [...ls, { key: nextKey(), qty: '', desc: '', hint: '' }])}>
        <Plus className="h-4 w-4" /> Add a line
      </button>
    </div>
  )
}

/** Lines that have a quantity, as the email's consumable rows. */
const linesToEmail = (lines) => lines.filter((l) => Number(l.qty) > 0).map((l) => ({ text: `${l.qty} ${l.desc}`.trim() }))

/**
 * One work period around the event (pre-event set-up or post-event tear-down): on/off, its own start and end
 * (a tear-down can finish the next morning) and its own crew numbers.
 */
function PhaseSection({ def, value, crew, hints, basis, onToggle, onTiming, onCrew, onSuggest, canSuggest, lines, setLines, itemBasis, stock }) {
  const hrs = phaseHours(value)
  const problem = value.on ? phaseProblem(value) : ''
  const overnight = hrs !== null && hrs > 0 && value.endDate && value.endDate !== value.startDate
  const Icon = def.key === 'teardown' ? Moon : Users
  return (
    <div className={`rounded-lg border p-3 ${value.on ? 'border-orange-200 bg-orange-50/40' : 'border-slate-200'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-slate-800">
          <input type="checkbox" className="h-4 w-4" checked={!!value.on} onChange={(e) => onToggle(e.target.checked)} />
          <Icon className="h-4 w-4 text-orange-600" /> {def.label}
        </label>
        {basis?.events > 0 && (
          <span className="text-xs text-slate-500">learned from {basis.events} past event{basis.events === 1 ? '' : 's'}</span>
        )}
      </div>
      {value.on && (
        <div className="mt-3 space-y-3">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <label className="block text-sm">
              <span className="mb-1 block text-slate-700">Starts (date)</span>
              <DateInput value={value.startDate} onChange={(e) => onTiming({ startDate: e.target.value })} />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-slate-700">Starts (time)</span>
              <input type="time" className="input" value={value.startTime} onChange={(e) => onTiming({ startTime: e.target.value })} />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-slate-700">Ends (date)</span>
              <DateInput value={value.endDate} onChange={(e) => onTiming({ endDate: e.target.value })} />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-slate-700">Ends (time)</span>
              <input type="time" className="input" value={value.endTime} onChange={(e) => onTiming({ endTime: e.target.value })} />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
            {hrs !== null && hrs > 0 && <span className="font-medium text-slate-700">{hoursLabel(hrs)}{overnight ? ' · runs into the next day' : ''}</span>}
            {canSuggest && (
              <button type="button" className="inline-flex items-center gap-1 text-primary-600 hover:underline" onClick={onSuggest}>
                <RotateCcw className="h-3 w-3" /> Use suggested times
              </button>
            )}
          </div>
          {problem && <p className="text-sm text-red-600" role="alert">{def.short}: {problem}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            {CREW_FIELDS.map((f) => (
              <label key={f.key} className="block text-sm">
                <span className="mb-1 block text-slate-700">{f.label}</span>
                <input type="number" inputMode="numeric" min="0" className="input" value={crew[f.key]} onChange={(e) => onCrew(f.key, numInput(e.target.value))} />
                {hints?.[f.key] && <span className="mt-0.5 block text-xs text-slate-400">{hints[f.key]}</span>}
              </label>
            ))}
          </div>
          <p className="text-sm font-medium text-slate-700">Technical personnel total: {technicalTotal(crew)}</p>
          {setLines && (
            <div>
              <h4 className="mb-1 text-sm font-semibold text-slate-700">
                Consumables for {def.short.toLowerCase()}
                {itemBasis?.events > 0 && <span className="ml-2 text-xs font-normal text-slate-500">learned from {itemBasis.events} past event{itemBasis.events === 1 ? '' : 's'}</span>}
              </h4>
              <ConsumableLines
                lines={lines}
                setLines={setLines}
                stock={stock}
                emptyText="Nothing to predict from yet (stock issued during this period at past events is only counted once that event's set-up / tear-down times were recorded). Add lines by hand if needed."
              />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function EventPlanner() {
  const { events } = useInventory()
  const [tab, setTab] = useState('plan')
  const [actuals, setActuals] = useState({}) // eventId -> { attendance, crew }
  const [actualsError, setActualsError] = useState('')

  const loadActuals = useCallback(async () => {
    try {
      const rows = await api.getPlannerActuals()
      setActuals(Object.fromEntries((Array.isArray(rows) ? rows : []).map((r) => [r.eventId, r])))
      setActualsError('')
    } catch (e) {
      console.error(e)
      setActualsError(e?.message || 'Could not load recorded event numbers')
    }
  }, [])
  useEffect(() => { loadActuals() }, [loadActuals])

  const tabs = [
    { id: 'plan', label: 'Plan an event', icon: Calculator },
    { id: 'record', label: 'Record event numbers', icon: ClipboardCheck },
  ]

  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 page-title">
          Event Planner <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold uppercase text-amber-800">Beta</span>
        </h1>
        <p className="page-subtitle">
          Indicative consumables and manpower for an event, including its pre-event set-up and post-event tear-down, based on what similar past events used per guest.
        </p>
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Event planner sections">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm ${
              tab === id ? 'bg-primary-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
            }`}
          >
            <Icon className="h-4 w-4" /> {label}
          </button>
        ))}
      </div>

      {actualsError && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Recorded numbers could not be loaded ({actualsError}). The rest of the app is not affected.
        </p>
      )}

      {tab === 'plan' ? (
        <PlanTab events={events} actuals={actuals} onGoRecord={() => setTab('record')} />
      ) : (
        <RecordTab events={events} actuals={actuals} onSaved={loadActuals} />
      )}
    </div>
  )
}

/* ------------------------------------------------------------------------------------------------ */
/* Plan                                                                                              */
/* ------------------------------------------------------------------------------------------------ */

function PlanTab({ events, actuals, onGoRecord }) {
  const { items, units } = useInventory()
  const { user } = useAuth()
  const [form, setForm] = useState({
    eventId: '', name: '', venue: '', date: '', startTime: '', endTime: '', attendance: '', source: '', buffer: '10', adjust: false,
    areas: [], venueAuto: false, // locations ticked from the site's cleaning plan; venueAuto: the venue text was filled from them
    requested: [], // areas an activation sheet asked for that the plan has no location for (sized from similar areas)
  })
  const [forecast, setForecast] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [crew, setCrew] = useState(emptyCrew)
  const [phases, setPhases] = useState(emptyPhases)
  const [phaseCrews, setPhaseCrews] = useState(emptyPhaseCrews)
  const [lines, setLines] = useState([])
  const [phaseLines, setPhaseLines] = useState({ setup: [], teardown: [] })
  const [usedHours, setUsedHours] = useState(null) // the shift-length settings the current forecast was built with
  const [copied, setCopied] = useState('')
  const reqId = useRef(0)
  const set = (patch) => setForm((f) => ({ ...f, ...patch }))

  // ---- cleaning plan (optional: the site's zones / duty posts) ----
  const { isAdmin } = usePermissions()
  const [cleaning, setCleaning] = useState({ loaded: false, plan: null, updatedAt: null, unreadable: false })
  const [calc, setCalc] = useState(null) // the cleaning deployment for the ticked locations
  const [calcLoading, setCalcLoading] = useState(false)
  const [calcError, setCalcError] = useState('')
  const [cleanersFrom, setCleanersFrom] = useState(null) // null | 'shift' | 'all': Cleaners follows the cleaning plan
  const [detailInEmail, setDetailInEmail] = useState(true)
  const [adj, setAdj] = useState({ estimates: true, teams: [], uplift: 0 }) // how the plan's gaps are filled (see CleaningDeployment)
  const [saveState, setSaveState] = useState('') // '' | 'saving' | 'saved': the plan log
  const [calcNonce, setCalcNonce] = useState(0) // bumped when the plan log changes, so the suggestions are worked out again
  const [areasNote, setAreasNote] = useState('')
  const [suggesting, setSuggesting] = useState(false)
  const [editor, setEditor] = useState({ open: false, seed: null, fromTemplate: false })
  const live = useRef({ calc: null, cleanersFrom: null }) // latest values for the async Calculate
  live.current = { calc, cleanersFrom }

  // Opened from an activation sheet ("Plan this in the Event Planner"): fill the boxes once. Nothing is calculated or saved
  // here; the person checks the details and presses Calculate as usual.
  const [handoff, setHandoff] = useState(null)
  useEffect(() => {
    const h = takeHandoff()
    if (!h) return
    const f = h.form || {}
    const text = (v) => (typeof v === 'string' ? v : '')
    setForm((cur) => ({
      ...cur,
      eventId: events.some((e) => e.id === f.eventId) ? f.eventId : '',
      name: text(f.name), venue: text(f.venue), venueAuto: false, date: text(f.date), startTime: text(f.startTime), endTime: text(f.endTime),
      attendance: /^\d+$/.test(text(f.attendance)) ? f.attendance : '', source: text(f.source),
      areas: Array.isArray(f.areas) ? f.areas.filter((x) => typeof x === 'string').slice(0, 150) : [],
      requested: Array.isArray(f.requested) ? f.requested.filter((x) => typeof x === 'string' && /^[\p{L}\p{N} '&().,/-]{1,60}$/u.test(x)).slice(0, 8) : [],
    }))
    setPhases((cur) => {
      const next = { ...cur }
      for (const { key } of PHASES) {
        const p = h.phases?.[key]
        if (p) next[key] = { ...emptyPhase(), on: true, startDate: text(p.startDate), startTime: text(p.startTime), endDate: text(p.endDate), endTime: text(p.endTime) }
      }
      return next
    })
    setHandoff({ title: text(f.name), notes: Array.isArray(h.notes) ? h.notes.map(String).slice(0, 12) : [] })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const loadCleaning = useCallback(async () => {
    try {
      const r = await api.getCleaningPlan()
      setCleaning({ loaded: true, plan: r?.plan || null, updatedAt: r?.updatedAt || null, unreadable: !!r?.unreadable })
    } catch (e) {
      // the plan is an extra: if it cannot be read the planner works exactly as it did before it existed
      console.error(e)
      setCleaning((c) => ({ ...c, loaded: true }))
    }
  }, [])
  useEffect(() => { loadCleaning() }, [loadCleaning])

  const plan = cleaning.plan
  const areasKey = form.areas.join(',')
  // estimates are on unless switched off; teams and the uplift only when chosen (empty values are not sent)
  const adjParams = { estimates: adj.estimates ? '' : '0', teams: adj.teams.join(','), uplift: adj.uplift || '' }
  const requestedKey = form.requested.join('|')
  const adjKey = `${adjParams.estimates}|${adjParams.teams}|${adjParams.uplift}|${requestedKey}`
  useEffect(() => {
    if (!plan || !form.areas.length) { setCalc(null); setCalcError(''); setCalcLoading(false); return undefined }
    let stale = false
    setCalcLoading(true)
    const t = setTimeout(async () => {
      try {
        const r = await api.calcCleaningPlan({ locations: areasKey, ...adjParams, requested: requestedKey })
        if (!stale) { setCalc(r); setCalcError('') }
      } catch (e) {
        if (!stale) { setCalc(null); setCalcError(e?.message || 'unknown error') }
      } finally {
        if (!stale) setCalcLoading(false)
      }
    }, 200)
    return () => { stale = true; clearTimeout(t) }
  }, [plan, areasKey, adjKey, calcNonce]) // eslint-disable-line react-hooks/exhaustive-deps

  // Cleaners follows the plan while it is switched on; with no usable result it lets go and keeps the number as it is
  useEffect(() => {
    if (!cleanersFrom || !forecast) return
    if (!calc) { if (!calcLoading) setCleanersFrom(null); return }
    const n = String(cleanersFor(calc, cleanersFrom))
    setCrew((c) => (c.cleaners === n ? c : { ...c, cleaners: n }))
  }, [cleanersFrom, calc, calcLoading, forecast])

  const setAreas = (ids) => {
    setAreasNote('')
    setForm((f) => {
      // the venue text follows the ticks while it is empty or was filled from them; typing in it takes it back
      const venue = !f.venue.trim() || f.venueAuto ? venueFromLocations(plan, ids) : f.venue
      return { ...f, areas: ids, venue, venueAuto: ids.length > 0 && (!f.venue.trim() || f.venueAuto) }
    })
  }
  // add suggested places to the ticks (kept in the plan's order, so the venue text and the e-mail read the same every time)
  const addAreas = (ids) => {
    if (!plan) return
    const want = new Set([...form.areas, ...ids])
    setAreas(plan.locations.filter((l) => want.has(l.id)).map((l) => l.id))
  }
  const savePlan = async () => {
    if (!calc) return
    const name = form.name.trim()
    if (!name) { toast.error('Give the event a name first.'); return }
    const typed = Number(crew.cleaners)
    const cleaners = forecast && crew.cleaners !== '' && Number.isInteger(typed) && typed >= 0 ? typed : cleanersFor(calc, cleanersFrom || 'shift')
    setSaveState('saving')
    try {
      await api.saveCleaningLog({
        eventId: form.eventId || null, name, date: form.date || '', venue: form.venue.trim().slice(0, 200), areas: form.areas, cleaners,
        attendance: toCount(form.attendance) || null, basis: cleanersFrom || 'manual', uplift: adj.uplift || 0,
      })
      setSaveState('saved')
      toast.success('Plan saved. It will be compared with what the event really needed.')
    } catch (e) {
      setSaveState('')
      toast.error(e?.message || 'Could not save the plan')
    }
  }
  const suggestAreas = async (venueText = form.venue) => {
    if (!plan || !venueText.trim()) return
    setSuggesting(true)
    try {
      const r = await api.calcCleaningPlan({ venue: venueText.trim() })
      const ids = r?.suggested || []
      if (!ids.length) { setAreasNote('No location in the plan matches that venue text. Tick them by hand.'); return }
      setForm((f) => ({ ...f, areas: ids, venueAuto: false }))
      setAreasNote('Ticked from the venue text. Check that they are the spaces in use.')
    } catch (e) {
      console.error(e)
      setAreasNote('Could not match the venue text just now. Tick the locations by hand.')
    } finally {
      setSuggesting(false)
    }
  }
  const openEditor = async () => {
    if (plan) return setEditor({ open: true, seed: plan, fromTemplate: false })
    try {
      const t = await api.getCleaningPlanTemplate()
      setEditor({ open: true, seed: t.plan, fromTemplate: true })
    } catch (e) {
      toast.error(e?.message || 'Could not load the built-in plan')
    }
  }

  const locations = useMemo(
    () => [...new Set(events.map((e) => (e.location || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [events]
  )

  const suggestFor = (key, f = form) => suggestPhase(key, { date: f.date, startTime: f.startTime, endTime: f.endTime })
  const togglePhase = (key, on) => {
    setPhases((p) => {
      const cur = p[key]
      // switching on with no times yet: start from the usual pattern for this event so nothing is typed from scratch
      const fill = on && !cur.startDate && !cur.endDate && !cur.startTime && !cur.endTime ? suggestFor(key) : {}
      return { ...p, [key]: { ...cur, ...fill, on } }
    })
  }
  const timePhase = (key, patch) => setPhases((p) => ({ ...p, [key]: { ...p[key], ...patch } }))
  const resetPhaseTimes = (key) => setPhases((p) => ({ ...p, [key]: { ...p[key], ...suggestFor(key) } }))

  // planned length of each period, for the optional shift-length adjustment (null = unknown, so that period is not scaled)
  const plannedHours = (f = form, ph = phases) => {
    const round = (h) => (h !== null && h > 0 ? Math.round(h * 100) / 100 : null)
    const forPhase = (key) => {
      const p = ph[key]
      if (p?.on && !phaseProblem(p)) return round(phaseHours(p))
      const sug = f.date ? suggestPhase(key, { date: f.date, startTime: f.startTime, endTime: f.endTime }) : null
      return sug ? round(phaseHours(sug)) : null // not switched on yet: the usual pattern, as switching it on would pre-fill
    }
    return { hours: round(clockHours(f.startTime, f.endTime)), setupHours: forPhase('setup'), teardownHours: forPhase('teardown') }
  }

  const pickEvent = (id) => {
    const ev = events.find((e) => e.id === id)
    if (!ev) return set({ eventId: '' })
    // an event whose set-up / tear-down was recorded before brings those periods and crews along
    const rec = actuals[id]
    if (rec?.phases && (rec.phases.setup || rec.phases.teardown)) {
      const loaded = phasesFromRecord(rec)
      setPhases(loaded.phases)
      setPhaseCrews(loaded.crews)
    }
    set({
      eventId: id,
      name: ev.name || '',
      venue: ev.location || '',
      venueAuto: false,
      areas: [], // the previous event's ticks do not apply to this one
      requested: [],

      date: ev.startDate ? String(ev.startDate).slice(0, 10) : '',
      attendance: actuals[id]?.attendance != null ? String(actuals[id].attendance) : form.attendance,
      // event-day times recorded for this event (Record event numbers) fill From / To
      ...(rec?.phases?.event ? { startTime: rec.phases.event.startTime || '', endTime: rec.phases.event.endTime || '' } : {}),
    })
    setAreasNote('')
    if (plan && ev.location) suggestAreas(ev.location) // pre-tick the locations the event's venue names (shown as a suggestion to check)
  }

  const calculate = async (bufferOverride) => {
    const buffer = typeof bufferOverride === 'string' ? bufferOverride : form.buffer // the button passes a click event, not a margin
    const attendance = toCount(form.attendance)
    if (!attendance) {
      setError('Enter the expected attendance (a whole number above 0).')
      return
    }
    setError('')
    setLoading(true)
    const mine = ++reqId.current
    try {
      const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || '' } catch { return '' } })()
      const ph = plannedHours()
      const data = await api.getPlannerForecast({
        attendance, location: form.venue.trim(), excludeEventId: form.eventId, tz,
        ...(form.adjust ? { adjustHours: 1, ...Object.fromEntries(Object.entries(ph).filter(([, v]) => v)) } : {}),
      })
      if (mine !== reqId.current) return // a newer calculation replaced this one
      setForecast(data)
      setUsedHours({ adjust: !!form.adjust, ...ph })

      const unitFor = (itemId, baseUnitId) => {
        const it = items.find((i) => i.id === itemId)
        return it ? baseAbbr(it, units) : 'pcs'
      }
      const toLines = (rows) =>
        (rows || [])
          .map((r) => ({
            key: nextKey(),
            itemId: r.itemId,
            qty: String(roundUpQty(r.predicted, toCount(buffer))),
            desc: `${unitFor(r.itemId, r.baseUnitId)} of ${r.name}`,
            hint: consumableHint(r),
          }))
          .filter((l) => l.qty !== '0')
      setLines(toLines(data.consumables?.rows))
      setPhaseLines({ setup: toLines(data.consumables?.phases?.setup?.rows), teardown: toLines(data.consumables?.phases?.teardown?.rows) })
      const next = emptyCrew()
      for (const r of data.crew?.rows || []) if (r.predicted !== null && r.predicted !== undefined) next[r.role] = String(r.predicted)
      // while Cleaners follows the cleaning plan, a recalculation keeps the plan's number instead of the past events'
      if (live.current.cleanersFrom && live.current.calc) next.cleaners = String(cleanersFor(live.current.calc, live.current.cleanersFrom))
      setCrew(next)
      // set-up / tear-down crews learned from past events (kept even while a phase is switched off)
      const nextPhase = emptyPhaseCrews()
      for (const { key } of PHASES) {
        for (const r of data.crew?.phases?.[key]?.rows || []) if (r.predicted !== null && r.predicted !== undefined) nextPhase[key][r.role] = String(r.predicted)
      }
      setPhaseCrews(nextPhase)
    } catch (e) {
      if (mine === reqId.current) setError(e?.message || 'Could not build the prediction')
    } finally {
      if (mine === reqId.current) setLoading(false)
    }
  }

  // "typically 3–5 · 2.5 per 100 guests" plus, when shift length was applied, how the hours changed the number
  const hintFor = (r) => {
    let t = r.model === 'flat' ? `usually ${r.low}–${r.high} whatever the attendance (does not grow with the crowd)` : `typically ${r.low}–${r.high} · ${r.per100} per 100 guests`
    if (r.outliers) t += ` · ${r.outliers} unusual past event${r.outliers === 1 ? '' : 's'} down-weighted`
    if (r.hours) {
      if (!r.hours.scaledFrom) t += ' · hours not recorded for past events, so not scaled'
      else if (r.hours.scale !== 1) t += ` · scaled ×${r.hours.scale} for ${hoursLabel(r.hours.planned)}${r.hours.capped ? ' (limited to 0.5×–2×)' : ''}`
      else t += ` · ${hoursLabel(r.hours.planned)}, same as past events`
    }
    return t
  }
  const crewHints = useMemo(() => {
    const out = {}
    for (const r of forecast?.crew?.rows || []) if (r.predicted !== null) out[r.role] = hintFor(r)
    return out
  }, [forecast])

  const phaseHints = useMemo(() => {
    const out = { setup: {}, teardown: {} }
    for (const { key } of PHASES) {
      for (const r of forecast?.crew?.phases?.[key]?.rows || []) if (r.predicted !== null) out[key][r.role] = hintFor(r)
    }
    return out
  }, [forecast])

  // the forecast no longer matches the shift-length switch or the planned hours: say so instead of silently showing old numbers
  const hoursStale = useMemo(() => {
    if (!forecast || !usedHours) return ''
    if (usedHours.adjust !== !!form.adjust) return form.adjust ? 'Shift-length adjustment was switched on after this prediction was built.' : 'Shift-length adjustment was switched off after this prediction was built.'
    if (!form.adjust) return ''
    const now = plannedHours()
    const changed = ['hours', 'setupHours', 'teardownHours'].some((k) => (now[k] || null) !== (usedHours[k] || null))
    return changed ? 'The planned hours changed after this prediction was built.' : ''
  }, [forecast, usedHours, form, phases]) // eslint-disable-line react-hooks/exhaustive-deps

  const email = useMemo(
    () =>
      buildEmail({
        eventName: form.name,
        venue: form.venue,
        date: form.date,
        startTime: form.startTime,
        endTime: form.endTime,
        source: form.source,
        crew,
        phases: Object.fromEntries(PHASES.map(({ key }) => [key, { ...phases[key], crew: phaseCrews[key], consumables: linesToEmail(phaseLines[key]) }])),
        consumables: linesToEmail(lines),
        senderName: user?.name,
        cleanersDetail: cleanersFrom && detailInEmail ? breakdownLines(calc, cleanersFrom) : [],
      }),
    [form, crew, phases, phaseCrews, lines, phaseLines, user?.name, calc, cleanersFrom, detailInEmail]
  )

  const flash = (what) => {
    setCopied(what)
    setTimeout(() => setCopied(''), 2500)
  }
  const doCopyRich = async () => {
    if (await copyRich(email.html, email.text)) { flash('rich'); toast.success('Copied. Paste it into a new Outlook message.') }
    else toast.error('Could not copy automatically. Select the preview text and copy it.')
  }
  const doCopyText = async () => {
    if (await copyText(email.text)) { flash('text'); toast.success('Plain-text email copied') }
    else toast.error('Could not copy automatically.')
  }

  const hasNothing = forecast && (forecast.consumables?.basis?.events || 0) === 0 && (forecast.crew?.basis?.events || 0) === 0

  // Stock check: what the plan will really ask for (event day + every period that goes into the email) against what is on hand
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const unitOf = useCallback((id) => { const it = itemById.get(id); return it ? baseAbbr(it, units) : '' }, [itemById, units])
  const check = useMemo(
    () => stockCheck([lines, ...PHASES.filter(({ key }) => phases[key].on && !phaseProblem(phases[key])).map(({ key }) => phaseLines[key])], items),
    [lines, phaseLines, phases, items]
  )
  const checkedCount = check.rows.filter((r) => r.status !== 'unknown').length
  const doCopyShortage = async () => {
    if (await copyText(shortageText(check.rows, { eventName: form.name.trim(), unitOf }))) toast.success('Shortage list copied')
    else toast.error('Could not copy automatically.')
  }

  // Past events that have no attendance recorded cannot be learned from: say so, with a way to fix it
  const missing = useMemo(() => eventsMissingNumbers(events, actuals), [events, actuals])

  // The past events the prediction rests on, so a wrong recorded number can be spotted instead of silently skewing it
  const basisEvents = useMemo(() => {
    const c = new Set(forecast?.consumables?.basis?.eventIds || [])
    const m = new Set(forecast?.crew?.basis?.eventIds || [])
    return (forecast?.history || []).filter((e) => c.has(e.id) || m.has(e.id)).map((e) => ({ ...e, forConsumables: c.has(e.id), forCrew: m.has(e.id) }))
  }, [forecast])

  return (
    <div className="space-y-5">
      <CleaningPlanEditor
        open={editor.open}
        onClose={() => setEditor((e) => ({ ...e, open: false }))}
        seed={editor.seed}
        fromTemplate={editor.fromTemplate}
        updatedAt={cleaning.updatedAt}
        hasSaved={!!plan}
        onSaved={async () => { await loadCleaning(); toast.success('Cleaning plan saved') }}
        onRemoved={async () => { setForm((f) => ({ ...f, areas: [], venueAuto: false })); setCleanersFrom(null); await loadCleaning(); toast.success('Cleaning plan removed') }}
      />
      {/* 1. the event */}
      <section className="card space-y-4 p-5">
        <h2 className="font-semibold text-slate-900">1. The event</h2>
        {handoff && (
          <div className="rounded-lg bg-primary-50 p-3 text-sm text-primary-900 ring-1 ring-primary-200" role="status" data-testid="planner-handoff">
            <p className="font-medium">Filled in from the activation sheet{handoff.title ? ` “${handoff.title}”` : ''}. Check the details, then press Calculate.</p>
            {handoff.notes.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">{handoff.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
            <button type="button" className="mt-1 text-xs font-medium underline" onClick={() => setHandoff(null)}>Dismiss</button>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm sm:col-span-2">
            <span className="mb-1 block font-medium text-slate-700">Use an existing event <span className="font-normal text-slate-400">(optional, fills the details below)</span></span>
            <select className="input" value={form.eventId} onChange={(e) => pickEvent(e.target.value)}>
              <option value="">— none, type the details —</option>
              {events.map((e) => (
                <option key={e.id} value={e.id}>{e.name} · {formatDate(e.startDate)} · {e.status}</option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">Event name</span>
            <input className="input" value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Socially Speaking Conference 2026" />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">Venue / area</span>
            <input className="input" list="planner-locations" value={form.venue} onChange={(e) => set({ venue: e.target.value, venueAuto: false })} placeholder="e.g. Main Bowl" />
            <datalist id="planner-locations">{locations.map((l) => <option key={l} value={l} />)}</datalist>
          </label>
          {plan && (
            <>
              <EventLocations
                plan={plan}
                selected={form.areas}
                onChange={setAreas}
                venueText={form.venue}
                onSuggest={() => suggestAreas()}
                suggesting={suggesting}
                note={areasNote}
                canEdit={isAdmin}
                onEdit={openEditor}
              />
              {form.areas.length > 0 && (
                <div className="sm:col-span-2">
                  <CleaningDeployment
                    calc={calc} loading={calcLoading} error={calcError} mode={cleanersFrom} onMode={setCleanersFrom} includeInEmail={detailInEmail} onIncludeInEmail={setDetailInEmail}
                    adj={adj} onAdj={setAdj} onAddLocations={addAreas}
                    onDismissRequested={(name) => set({ requested: form.requested.filter((x) => x !== name) })}
                    onSavePlan={savePlan} saveState={saveState} canLink={!!form.eventId}
                    plan={plan} event={{ name: form.name, date: form.date, venue: form.venue, startTime: form.startTime, endTime: form.endTime, attendance: toCount(form.attendance) }}
                    onLogChanged={() => setCalcNonce((n) => n + 1)}
                  />
                </div>
              )}
            </>
          )}
          {!plan && cleaning.loaded && isAdmin && (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-slate-50 p-3 text-xs text-slate-600 sm:col-span-2" data-testid="planner-locations-setup">
              <Info className="h-4 w-4 shrink-0" />
              <span>
                {cleaning.unreadable ? 'This site’s saved cleaning plan could not be read.' : 'No event locations are set up for this site yet.'} Add them and planners can tick the spaces an event uses to get the cleaning team from the cleaning plan.
              </span>
              <button type="button" className="font-medium text-primary-600 underline" onClick={openEditor}>Set up event locations</button>
            </p>
          )}
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">Date</span>
            <DateInput value={form.date} onChange={(e) => set({ date: e.target.value })} />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-slate-700">From</span>
              <input type="time" className="input" value={form.startTime} onChange={(e) => set({ startTime: e.target.value })} />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-slate-700">To</span>
              <input type="time" className="input" value={form.endTime} onChange={(e) => set({ endTime: e.target.value })} />
            </label>
          </div>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">Expected attendance</span>
            <input type="number" inputMode="numeric" min="1" className="input" value={form.attendance} onChange={(e) => set({ attendance: numInput(e.target.value) })} placeholder="e.g. 3000" />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">Safety margin on consumables (%)</span>
            <input type="number" inputMode="numeric" min="0" max="100" className="input" value={form.buffer} onChange={(e) => set({ buffer: numInput(e.target.value) })} />
          </label>
          <div className="sm:col-span-2">
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 h-4 w-4" checked={!!form.adjust} onChange={(e) => set({ adjust: e.target.checked })} />
              <span>
                <span className="block font-medium text-slate-700">Adjust crew for shift length</span>
                <span className="block text-xs text-slate-500">
                  Scales each crew number by this event's planned hours (event day From / To, set-up and tear-down times) compared with the hours past events recorded, limited to 0.5×–2×.
                  Needs hours recorded on past events (Record event numbers); consumables stay per guest. Off by default.
                </span>
              </span>
            </label>
            {form.adjust && !clockHours(form.startTime, form.endTime) && (
              <p className="mt-1 pl-6 text-xs text-amber-700">Enter the event From / To times above to scale the event-day crew (set-up and tear-down use their own times).</p>
            )}
          </div>
          <label className="block text-sm sm:col-span-2">
            <span className="mb-1 block font-medium text-slate-700">Activation sheet received from <span className="font-normal text-slate-400">(used in the email)</span> <Link to="/activation" className="ml-1 text-xs font-normal text-primary-600 underline">Fill from an activation sheet</Link></span>
            <input className="input" value={form.source} onChange={(e) => set({ source: e.target.value })} placeholder="e.g. Q21" />
          </label>
        </div>
        {missing.length > 0 && (
          <p className="flex gap-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-600" data-testid="planner-missing-numbers">
            <Info className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {missing.length} past event{missing.length === 1 ? ' has' : 's have'} no attendance recorded. If stock was issued to {missing.length === 1 ? 'it' : 'them'}, recording it lets the planner learn from {missing.length === 1 ? 'it' : 'them'} (more events means better predictions).{' '}
              <button type="button" className="font-medium text-primary-600 underline" onClick={onGoRecord}>Record event numbers</button>
            </span>
          </p>
        )}
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        <button className="btn-primary" onClick={() => calculate()} disabled={loading}>
          <Calculator className="h-4 w-4" /> {loading ? 'Calculating…' : forecast ? 'Recalculate (resets the numbers below)' : 'Calculate prediction'}
        </button>
      </section>

      {/* 2. the prediction */}
      {forecast && (
        <section className="card space-y-5 p-5">
          <div>
            <h2 className="font-semibold text-slate-900">2. Predicted needs <span className="font-normal text-slate-400">(edit anything before sending)</span></h2>
            <div className="mt-2 flex flex-wrap gap-2">
              <Confidence basis={forecast.consumables?.basis} label="Consumables" />
              <Confidence basis={forecast.crew?.basis} label="Manpower" />
            </div>
            {(forecast.accuracy?.crew || forecast.accuracy?.consumables) && (
              <div className="mt-2 space-y-1 text-xs text-slate-600" data-testid="planner-accuracy">
                <p className="font-medium text-slate-700">How accurate was this method on your own past events?</p>
                {accuracyLine('Manpower', forecast.accuracy?.crew) && <p>{accuracyLine('Manpower', forecast.accuracy.crew)}</p>}
                {accuracyLine('Consumables', forecast.accuracy?.consumables) && <p>{accuracyLine('Consumables', forecast.accuracy.consumables)}</p>}
                {forecast.accuracy?.consumables && forecast.accuracy.consumables.suggestedMarginPct !== toCount(form.buffer) && (
                  <p>
                    A safety margin of <strong>{forecast.accuracy.consumables.suggestedMarginPct}%</strong> would have covered most past shortfalls (you are using {toCount(form.buffer)}%).{' '}
                    <button
                      type="button"
                      className="font-medium text-primary-600 underline"
                      onClick={() => { const m = String(forecast.accuracy.consumables.suggestedMarginPct); set({ buffer: m }); calculate(m) }}
                    >
                      Use {forecast.accuracy.consumables.suggestedMarginPct}% and recalculate
                    </button>{' '}
                    (resets the numbers below)
                  </p>
                )}
              </div>
            )}
            {basisEvents.length > 0 && (
              <details className="mt-2 text-xs text-slate-600" data-testid="planner-basis">
                <summary className="cursor-pointer font-medium text-slate-700">Which past events is this based on? ({basisEvents.length})</summary>
                <ul className="mt-1 space-y-0.5">
                  {basisEvents.map((e) => (
                    <li key={e.id}>
                      {e.name} · {formatDate(e.startDate)}{e.location ? ` · ${e.location}` : ''} · {Number(e.attendance).toLocaleString()} guests{' '}
                      <span className="text-slate-400">({e.forConsumables && e.forCrew ? 'consumables and manpower' : e.forConsumables ? 'consumables' : 'manpower'})</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-slate-400">A wrong attendance or crew number here skews the prediction. Fix it under Record event numbers.</p>
              </details>
            )}
            {hasNothing && (
              <p className="mt-3 flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
                <Info className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  There is nothing to learn from yet. Record the attendance (and crew) of past events that had stock issued to them, using{' '}
                  <button className="font-medium underline" onClick={onGoRecord}>Record event numbers</button>. You can still type the numbers below by hand and use the email.
                </span>
              </p>
            )}
            <p className="mt-2 text-xs text-slate-500">
              Indicative only: lines that grow with the crowd are scaled per guest, fixed-size teams and fixed amounts stay flat, and recent events count more. Treat it as a starting point, not a guarantee.
            </p>
            {forecast.crew?.hours && (
              <p className="mt-1 text-xs text-slate-500">
                Shift length applied to crew: past events with recorded hours are scaled to the planned hours. Event day: {forecast.crew.hours.events} of {forecast.crew.hours.of} past events had hours recorded.
              </p>
            )}
            {hoursStale && (
              <p className="mt-2 flex gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800" role="status">
                <Info className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{hoursStale} Press Recalculate to apply it (this resets the numbers below).</span>
              </p>
            )}
          </div>

          <div>
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-700"><Users className="h-4 w-4" /> Manpower on the event day</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              {CREW_FIELDS.map((f) => (
                <label key={f.key} className="block text-sm">
                  <span className="mb-1 block text-slate-700">{f.label}</span>
                  <input
                    type="number" inputMode="numeric" min="0" className="input" value={crew[f.key]}
                    onChange={(e) => { if (f.key === 'cleaners') setCleanersFrom(null); setCrew((c) => ({ ...c, [f.key]: numInput(e.target.value) })) }}
                  />
                  {f.key === 'cleaners' && cleanersFrom && calc && (
                    <span className="mt-0.5 block text-xs font-medium text-primary-700">From the cleaning plan: {cleanersFrom === 'all' ? `all ${calc.shifts.length} shifts` : calc.shifts.length > 1 ? 'per shift' : 'on duty'}</span>
                  )}
                  {crewHints[f.key] && <span className="mt-0.5 block text-xs text-slate-400">{f.key === 'cleaners' && cleanersFrom ? `past events: ${crewHints[f.key]}` : crewHints[f.key]}</span>}
                </label>
              ))}
            </div>
            <p className="mt-2 text-sm font-medium text-slate-700">Technical personnel total (HVAC + Plumbing + Electrical + Generator): {technicalTotal(crew)}</p>
          </div>

          <div>
            <h3 className="mb-2 text-sm font-semibold text-slate-700">Consumables on the event day</h3>
            <ConsumableLines lines={lines} setLines={setLines} stock={check.byItem} emptyText="No consumable history to predict from. Add lines by hand if needed." />
          </div>

          <div>
            <h3 className="mb-1 text-sm font-semibold text-slate-700">Before and after the event</h3>
            <p className="mb-2 text-xs text-slate-500">
              Switch on a set-up day and/or a tear-down. Each gets its own table in the email with its own hours, crew and consumables; a tear-down can run overnight.
              {!form.date && ' Enter the event date above to get suggested times.'}
            </p>
            <div className="space-y-3">
              {PHASES.map((def) => (
                <PhaseSection
                  key={def.key}
                  def={def}
                  value={phases[def.key]}
                  crew={phaseCrews[def.key]}
                  hints={phaseHints[def.key]}
                  basis={forecast?.crew?.phases?.[def.key]?.basis}
                  itemBasis={forecast?.consumables?.phases?.[def.key]?.basis}
                  lines={phaseLines[def.key]}
                  stock={check.byItem}
                  setLines={(fn) => setPhaseLines((pl) => ({ ...pl, [def.key]: typeof fn === 'function' ? fn(pl[def.key]) : fn }))}
                  canSuggest={!!form.date}
                  onToggle={(on) => togglePhase(def.key, on)}
                  onTiming={(patch) => timePhase(def.key, patch)}
                  onCrew={(k, v) => setPhaseCrews((c) => ({ ...c, [def.key]: { ...c[def.key], [k]: v } }))}
                  onSuggest={() => resetPhaseTimes(def.key)}
                />
              ))}
            </div>
            {PHASES.some(({ key }) => phases[key].on && phaseProblem(phases[key])) && (
              <p className="mt-2 text-xs text-amber-700">A period with unfinished times is left out of the email until its times are fixed.</p>
            )}
            {PHASES.filter(({ key }) => {
              const p = phases[key]
              return p.on && !phaseProblem(p) && !Object.values(phaseCrews[key]).some((v) => toCount(v) > 0) && !phaseLines[key].some((l) => Number(l.qty) > 0)
            }).map((d) => (
              <p key={d.key} className="mt-2 text-xs text-amber-700">{d.short} has no crew or consumables yet, so it is left out of the email until you add some.</p>
            ))}
          </div>

          {checkedCount > 0 && (
            <div data-testid="planner-stock-check">
              <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold text-slate-700"><Package className="h-4 w-4" /> Stock check</h3>
              {check.shortCount === 0 ? (
                <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">All {checkedCount} planned consumable{checkedCount === 1 ? ' is' : 's are'} in stock right now.</p>
              ) : (
                <div className="rounded-lg border border-red-200 bg-red-50/50 p-3">
                  <p className="text-sm font-medium text-red-700">{check.shortCount} of {checkedCount} planned consumable{checkedCount === 1 ? ' is' : 's are'} short of what this plan asks for.</p>
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full min-w-[22rem] text-left text-sm">
                      <thead className="text-xs text-slate-500">
                        <tr><th className="py-1 pr-2 font-medium">Item</th><th className="px-2 text-right font-medium">Needed</th><th className="px-2 text-right font-medium">In stock</th><th className="pl-2 text-right font-medium">Short</th></tr>
                      </thead>
                      <tbody>
                        {check.rows.filter((r) => r.status === 'short').map((r) => (
                          <tr key={r.itemId} className="border-t border-red-100">
                            <td className="py-1 pr-2 text-slate-800">{r.name}{r.sku && <span className="ml-1 text-xs text-slate-400">{r.sku}</span>}</td>
                            <td className="px-2 text-right tabular-nums">{fmtQty(r.needed)} {unitOf(r.itemId)}</td>
                            <td className="px-2 text-right tabular-nums">{fmtQty(r.available)}</td>
                            <td className="pl-2 text-right font-semibold tabular-nums text-red-700">{fmtQty(r.short)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <button className="btn-secondary mt-2" onClick={doCopyShortage}><Copy className="h-4 w-4" /> Copy shortage list</button>
                </div>
              )}
              <p className="mt-1 text-xs text-slate-400">
                Compared with the stock on hand now, adding up the event day and the periods that go into the email. It does not reserve stock or look at other events, and lines you typed by hand are not checked.
              </p>
            </div>
          )}

        </section>
      )}

      {/* 3. the email */}
      {forecast && (
        <section className="card space-y-3 p-5">
          <h2 className="font-semibold text-slate-900">3. Email</h2>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">Subject</span>
            <input className="input" readOnly value={email.subject} onFocus={(e) => e.target.select()} />
          </label>
          <div>
            <span className="mb-1 block text-sm font-medium text-slate-700">Preview</span>
            {/* email.html is built from escaped text only (see buildEmail) */}
            <div className="max-h-[28rem] overflow-auto rounded-lg border border-slate-200 bg-white p-4 text-sm" dangerouslySetInnerHTML={{ __html: email.html }} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" onClick={doCopyRich}><Copy className="h-4 w-4" /> {copied === 'rich' ? 'Copied ✓' : 'Copy for Outlook'}</button>
            <button className="btn-secondary" onClick={doCopyText}><Copy className="h-4 w-4" /> {copied === 'text' ? 'Copied ✓' : 'Copy plain text'}</button>
            <a className="btn-secondary" href={mailtoLink(email.subject, email.text)}><Mail className="h-4 w-4" /> Open in mail app</a>
          </div>
          <p className="text-xs text-slate-400">
            “Copy for Outlook” pastes the table with its formatting. Add the recipients yourself. Nothing is sent from this app.
          </p>
        </section>
      )}

      {!forecast && (
        <p className="text-sm text-slate-500">
          New here? First <Link to="/events" className="text-primary-600 hover:underline">issue stock to events</Link> as usual, then use{' '}
          <button className="text-primary-600 hover:underline" onClick={onGoRecord}>Record event numbers</button> to add attendance and crew counts. Each recorded event makes the prediction better.
        </p>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------------------------------------ */
/* Record                                                                                            */
/* ------------------------------------------------------------------------------------------------ */

function RecordTab({ events, actuals, onSaved }) {
  const { refreshEvents } = useInventory()
  const [eventId, setEventId] = useState('')
  const [attendance, setAttendance] = useState('')
  const [crew, setCrew] = useState(emptyCrew)
  const [phases, setPhases] = useState(emptyPhases)
  const [phaseCrews, setPhaseCrews] = useState(emptyPhaseCrews)
  const [eventTimes, setEventTimes] = useState({ startTime: '', endTime: '' })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  // load what is already recorded whenever another event is chosen
  useEffect(() => {
    const a = actuals[eventId]
    setAttendance(a?.attendance != null ? String(a.attendance) : '')
    const next = emptyCrew()
    for (const k of Object.keys(next)) if (a?.crew?.[k] !== undefined && a.crew[k] !== null) next[k] = String(a.crew[k])
    setCrew(next)
    const loaded = phasesFromRecord(a)
    setPhases(loaded.phases)
    setPhaseCrews(loaded.crews)
    setEventTimes({ startTime: a?.phases?.event?.startTime || '', endTime: a?.phases?.event?.endTime || '' })
    setError('')
  }, [eventId]) // eslint-disable-line react-hooks/exhaustive-deps

  const event = events.find((e) => e.id === eventId)
  const eventDate = event?.startDate ? String(event.startDate).slice(0, 10) : ''
  const togglePhase = (key, on) =>
    setPhases((p) => {
      const cur = p[key]
      const empty = !cur.startDate && !cur.endDate && !cur.startTime && !cur.endTime
      return { ...p, [key]: { ...cur, ...(on && empty ? suggestPhase(key, { date: eventDate }) : {}), on } }
    })
  const recorded = events.filter((e) => actuals[e.id])

  const save = async (clear = false) => {
    if (!eventId) return
    if (!clear) {
      const bad = PHASES.find(({ key }) => phases[key].on && phaseProblem(phases[key]))
      if (bad) {
        setError(`${bad.short}: ${phaseProblem(phases[bad.key])}`)
        return
      }
    }
    if (!clear) {
      const { startTime, endTime } = eventTimes
      if (!!startTime !== !!endTime) { setError('Event day: enter both the start and end time, or leave them both empty.'); return }
      if (startTime && startTime === endTime) { setError('Event day: the start and end time are the same.'); return }
    }
    setSaving(true)
    setError('')
    try {
      await api.savePlannerActuals(
        eventId,
        clear
          ? { attendance: null, crew: null, phases: null, eventTimes: null }
          : { attendance, crew, phases: phasesPayload(phases, phaseCrews), eventTimes: eventTimes.startTime && eventTimes.endTime ? eventTimes : null }
      )
      await onSaved()
      refreshEvents() // not awaited: lets the issue forms pick up the recorded times
      toast.success(clear ? 'Numbers cleared for this event' : 'Event numbers saved')
      if (clear) setEventId('')
    } catch (e) {
      setError(e?.message || 'Could not save')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-5">
      <section className="card space-y-4 p-5">
        <div>
          <h2 className="font-semibold text-slate-900">What did the event actually need?</h2>
          <p className="text-sm text-slate-500">
            Fill this in after an event. Only events that are <strong>active or completed</strong> and have stock issued to them are used for predictions.
            Leave a box empty if you do not know it.
          </p>
        </div>
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-slate-700">Event</span>
          <select className="input" value={eventId} onChange={(e) => setEventId(e.target.value)}>
            <option value="">— choose an event —</option>
            {events.map((e) => (
              <option key={e.id} value={e.id}>{e.name} · {formatDate(e.startDate)} · {e.status}{actuals[e.id] ? ' ✓' : ''}</option>
            ))}
          </select>
        </label>

        {eventId && (
          <>
            {event?.status === 'upcoming' && (
              <p className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-600">
                This event is still “upcoming”, so it will not be used for predictions until its status is changed to active or completed.
              </p>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm sm:col-span-2">
                <span className="mb-1 block font-medium text-slate-700">Attendance (head-count)</span>
                <input type="number" inputMode="numeric" min="0" className="input" value={attendance} onChange={(e) => setAttendance(numInput(e.target.value))} />
              </label>
              {CREW_FIELDS.map((f) => (
                <label key={f.key} className="block text-sm">
                  <span className="mb-1 block text-slate-700">{f.label}</span>
                  <input type="number" inputMode="numeric" min="0" className="input" value={crew[f.key]} onChange={(e) => setCrew((c) => ({ ...c, [f.key]: numInput(e.target.value) }))} />
                </label>
              ))}
            </div>
            <p className="text-sm font-medium text-slate-700">Technical personnel total (HVAC + Plumbing + Electrical + Generator): {technicalTotal(crew)}</p>
            <div className="grid grid-cols-2 gap-3 sm:max-w-md">
              <label className="block text-sm">
                <span className="mb-1 block text-slate-700">Event day: crew worked from</span>
                <input type="time" className="input" value={eventTimes.startTime} onChange={(e) => setEventTimes((t) => ({ ...t, startTime: e.target.value }))} />
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-slate-700">to</span>
                <input type="time" className="input" value={eventTimes.endTime} onChange={(e) => setEventTimes((t) => ({ ...t, endTime: e.target.value }))} />
              </label>
              <p className="col-span-2 -mt-1 text-xs text-slate-500">
                {clockHours(eventTimes.startTime, eventTimes.endTime) !== null ? `${hoursLabel(clockHours(eventTimes.startTime, eventTimes.endTime))}. ` : ''}
                Optional. Lets the planner scale the event-day crew to a longer or shorter event (an end before the start means it ends the next day).
              </p>
            </div>
            <p className="text-xs text-slate-500">The numbers above are for the event day itself. Add the set-up day and tear-down below if they had their own crew. Their start and end times also let the planner count stock issued during each period as that period's consumables.</p>
            <div className="space-y-3">
              {PHASES.map((def) => (
                <PhaseSection
                  key={def.key}
                  def={def}
                  value={phases[def.key]}
                  crew={phaseCrews[def.key]}
                  canSuggest={!!eventDate}
                  onToggle={(on) => togglePhase(def.key, on)}
                  onTiming={(patch) => setPhases((p) => ({ ...p, [def.key]: { ...p[def.key], ...patch } }))}
                  onCrew={(k, v) => setPhaseCrews((c) => ({ ...c, [def.key]: { ...c[def.key], [k]: v } }))}
                  onSuggest={() => setPhases((p) => ({ ...p, [def.key]: { ...p[def.key], ...suggestPhase(def.key, { date: eventDate }) } }))}
                />
              ))}
            </div>
            {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary" disabled={saving} onClick={() => save(false)}><Save className="h-4 w-4" /> {saving ? 'Saving…' : 'Save numbers'}</button>
              {actuals[eventId] && (
                <button className="btn-ghost text-red-600 hover:bg-red-50" disabled={saving} onClick={() => save(true)}><Trash2 className="h-4 w-4" /> Clear</button>
              )}
            </div>
          </>
        )}
      </section>

      <section className="card p-5">
        <h2 className="mb-2 font-semibold text-slate-900">Recorded so far ({recorded.length})</h2>
        {recorded.length === 0 ? (
          <p className="text-sm text-slate-500">Nothing recorded yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {recorded.map((e) => {
              const a = actuals[e.id]
              const people = Object.values(a.crew || {}).reduce((s, v) => s + (Number(v) || 0), 0)
              return (
                <li key={e.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-800">{e.name}</p>
                    <p className="text-xs text-slate-500">
                      {formatDate(e.startDate)}{e.location ? ` · ${e.location}` : ''} · {e.status}
                    </p>
                  </div>
                  <div className="shrink-0 text-right text-xs text-slate-500">
                    <p>{a.attendance != null ? `${a.attendance.toLocaleString()} guests` : 'no head-count'}</p>
                    <p>{people ? `${people} staff recorded` : 'no crew recorded'}</p>
                    {PHASES.some(({ key }) => a.phases?.[key]) && (
                      <p>{PHASES.filter(({ key }) => a.phases?.[key]).map((d) => d.short).join(' + ')} recorded</p>
                    )}
                  </div>
                  <button className="btn-ghost shrink-0 text-xs text-primary-600" onClick={() => setEventId(e.id)}>Edit</button>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
