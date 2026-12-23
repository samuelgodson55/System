import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ClipboardList, Copy, FileText, Pencil, Plus, Save, Trash2 } from 'lucide-react'
import { useInventory } from '../context/InventoryContext'
import { api } from '../utils/api'
import { toast } from '../utils/toast'
import { useConfirm } from '../components/ConfirmProvider'
import { useUnsavedChanges } from '../hooks/useUnsavedChanges'
import SheetForm from '../components/activation/SheetForm'
import Issues from '../components/activation/Issues'
import RunSheetView from '../components/activation/RunSheetView'
import { checkSheet, countLevels, emptySheet, fmtDay, plannerHandoff, stashHandoff, toForm, toPayload } from '../utils/activationSheet'

/**
 * Activation sheets: the form the event team sends Facility Management before an event. Fill it in here, see what is
 * missing or contradictory, print the run sheet, and send the details to the Event Planner. It never touches stock.
 */
const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export default function ActivationSheets() {
  const { events } = useInventory()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [state, setState] = useState({ loading: true, sheets: [], error: '', unreadable: false })
  const [plan, setPlan] = useState(null)
  const [view, setView] = useState({ mode: 'list' }) // list | edit | run
  const [form, setForm] = useState(emptySheet)
  const [baseline, setBaseline] = useState(() => JSON.stringify(emptySheet()))
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    try {
      const r = await api.getActivationSheets()
      setState({ loading: false, sheets: r?.sheets || [], error: '', unreadable: !!r?.unreadable })
    } catch (e) {
      console.error(e)
      setState((s) => ({ ...s, loading: false, error: e?.message || 'Could not load the activation sheets' }))
    }
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    // the cleaning plan only adds extra checks; if it cannot be read everything else works the same
    api.getCleaningPlan().then((r) => setPlan(r?.plan || null)).catch(() => setPlan(null))
  }, [])

  const dirty = view.mode === 'edit' && JSON.stringify(form) !== baseline
  const { markSaved } = useUnsavedChanges(dirty)
  const ctx = useMemo(() => ({ plan, today: today() }), [plan])
  const issues = useMemo(() => checkSheet(form, ctx), [form, ctx])

  // Ctrl+S / Cmd+S saves the sheet being edited
  useEffect(() => {
    if (view.mode !== 'edit') return undefined
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return
      e.preventDefault()
      if (!saving && !e.repeat) save()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const open = (saved, mode) => {
    const f = toForm(saved)
    setForm(f)
    setBaseline(JSON.stringify(f))
    setView({ mode, id: saved?.id || null, updatedAt: saved?.updatedAt || null })
  }
  const startNew = () => open(null, 'edit')
  const duplicate = (saved) => {
    const f = toForm(saved)
    // dates, sign-off and the link belong to the old event: leaving them would carry stale dates into a new sheet
    const blank = {
      ...f, title: `${f.title} (copy)`, reference: '', eventId: '', startDate: '', endDate: '', mainDate: '', setupDate: '', setupEndDate: '',
      authorisedBy: '', authorisedDate: '', authorisedTime: '',
      power: f.power.map((p) => ({ ...p, date: '' })),
      security: { ...f.security, briefingDate: '', layoutSent: false },
      tearDown: { ...f.tearDown, date: '' },
    }
    setForm(blank)
    setBaseline(JSON.stringify(emptySheet()))
    setView({ mode: 'edit', id: null, updatedAt: null })
  }

  const save = async ({ thenRun = false } = {}) => {
    if (!form.title.trim()) return toast.error('Give the sheet a name first.')
    setSaving(true)
    try {
      const payload = toPayload(form)
      const saved = view.id
        ? await api.updateActivationSheet(view.id, { sheet: payload, expectedUpdatedAt: view.updatedAt })
        : await api.createActivationSheet({ sheet: payload })
      markSaved()
      toast.success('Activation sheet saved.')
      await load()
      open(saved, thenRun ? 'run' : 'edit')
    } catch (e) {
      toast.error(e?.status === 409 ? `${e.message}` : `Could not save: ${e?.message || 'the server refused it'}`)
    } finally {
      setSaving(false)
    }
  }

  const remove = async (saved) => {
    const ok = await confirm({ title: `Delete “${saved.title}”?`, message: 'The activation sheet is removed. Events and stock are not affected.', confirmLabel: 'Delete sheet', tone: 'danger' })
    if (!ok) return
    try {
      await api.deleteActivationSheet(saved.id)
      toast.success('Sheet deleted.')
      if (view.id === saved.id) setView({ mode: 'list' })
      load()
    } catch (e) {
      toast.error(`Could not delete: ${e?.message || 'the server refused it'}`)
    }
  }

  const goBack = async () => {
    if (dirty && !(await confirm({ title: 'Leave without saving?', message: 'The changes to this sheet have not been saved.', confirmLabel: 'Leave', tone: 'danger' }))) return
    markSaved()
    setView({ mode: 'list' })
  }
  const toPlanner = () => {
    if (!stashHandoff(plannerHandoff(form, plan))) toast.error('Could not pass the sheet to the planner.')
    else navigate('/planner')
  }

  /* ----------------------------------------------------------------------------------------------- */
  const header = (
    <div className="page-header">
      <div>
        <h1 className="page-title">Activation Sheets</h1>
        <p className="page-subtitle">Enter the few details the forecast needs from the sheet, catch date and time mistakes, then plan the event.</p>
      </div>
      {view.mode === 'list' && (
        <div className="page-actions"><button type="button" className="btn-primary" onClick={startNew} data-testid="new-sheet"><Plus className="h-4 w-4" /> New activation sheet</button></div>
      )}
    </div>
  )

  if (view.mode === 'run') {
    return (
      <div className="space-y-5">
        {header}
        <RunSheetView sheet={form} issues={issues} onBack={goBack} onEdit={() => setView((v) => ({ ...v, mode: 'edit' }))} onPlanner={toPlanner} />
      </div>
    )
  }

  if (view.mode === 'edit') {
    return (
      <div className="space-y-5">
        {header}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn-ghost btn-sm" onClick={goBack}>Back to all sheets</button>
          <span className="flex-1" />
          {dirty && <span className="text-xs text-amber-700" role="status">Unsaved changes</span>}
          <button type="button" className="btn-secondary btn-sm" disabled={saving} onClick={() => save({ thenRun: true })}><FileText className="h-4 w-4" /> Save and view run sheet</button>
          <button type="button" className="btn-primary btn-sm" disabled={saving} onClick={() => save()} data-testid="save-sheet"><Save className="h-4 w-4" /> {saving ? 'Saving…' : 'Save'}</button>
        </div>
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <SheetForm sheet={form} onChange={setForm} events={events} />
          <aside className="lg:sticky lg:top-4 lg:self-start">
            <div className="card p-4">
              <h2 className="card-title mb-3">Checks</h2>
              <p className="mb-3 text-xs text-slate-500">These update as you type. They never stop you saving: a half-filled sheet is normal.</p>
              <Issues issues={issues} onFix={(i) => setForm((f) => i.fix.apply(f))} />
            </div>
          </aside>
        </div>
      </div>
    )
  }

  // list
  return (
    <div className="space-y-5">
      {header}
      {state.error && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Could not load the sheets ({state.error}). The rest of the app is not affected.</p>}
      {state.unreadable && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">The saved sheets for this site could not be read, so saving is switched off to protect them. Ask an administrator to check the stored data.</p>}
      {state.loading ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : state.sheets.length === 0 ? (
        <div className="card flex flex-col items-center gap-2 p-10 text-center">
          <ClipboardList className="h-8 w-8 text-slate-300" />
          <p className="text-sm font-medium text-slate-700">No activation sheets yet</p>
          <p className="max-w-md text-sm text-slate-500">Create one from the paper or PDF sheet the event team sent. The app will point out anything missing or contradictory and build the run sheet for the day.</p>
          <button type="button" className="btn-primary mt-2" onClick={startNew}><Plus className="h-4 w-4" /> New activation sheet</button>
        </div>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2" data-testid="sheet-list">
          {state.sheets.map((s) => {
            const f = toForm(s)
            const c = countLevels(checkSheet(f, ctx))
            return (
              <li key={s.id} className="card flex flex-col gap-3 p-4">
                <div>
                  <p className="font-medium text-slate-900">{s.title}</p>
                  <p className="text-xs text-slate-500">
                    {[s.reference, s.startDate ? `${fmtDay(s.startDate)}${s.endDate && s.endDate !== s.startDate ? ` to ${fmtDay(s.endDate)}` : ''}` : 'No date yet', s.guestsMax ? `${Number(s.guestsMax).toLocaleString('en')} guests` : ''].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <p className="flex flex-wrap gap-2 text-xs">
                  {c.error > 0 && <span className="rounded-full bg-red-50 px-2 py-0.5 font-medium text-red-700 ring-1 ring-red-200">{c.error} to fix</span>}
                  {c.warn > 0 && <span className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-700 ring-1 ring-amber-200">{c.warn} to confirm</span>}
                  {c.error === 0 && c.warn === 0 && <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-700 ring-1 ring-emerald-200">Looks complete</span>}
                </p>
                <div className="mt-auto flex flex-wrap gap-2">
                  <button type="button" className="btn-primary btn-sm" onClick={() => open(s, 'run')}><FileText className="h-4 w-4" /> Run sheet</button>
                  <button type="button" className="btn-secondary btn-sm" onClick={() => open(s, 'edit')}><Pencil className="h-4 w-4" /> Open</button>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => duplicate(s)}><Copy className="h-4 w-4" /> Copy</button>
                  <button type="button" className="btn-ghost btn-sm text-red-600" onClick={() => remove(s)} aria-label={`Delete ${s.title}`}><Trash2 className="h-4 w-4" /></button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
