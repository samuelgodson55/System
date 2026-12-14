import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Upload, Download, FileSpreadsheet, FileType2, Loader2, CheckCircle2, AlertTriangle, ArrowLeft, Info,
} from 'lucide-react'
import Modal from './Modal'
import { api } from '../utils/api'
import { useInventory } from '../context/InventoryContext'
import { usePermissions } from '../hooks/usePermissions'
import { downloadBlob } from '../utils/export'
import { toast } from '../utils/toast'
import {
  readImportFile, buildTemplateXlsx, buildTemplateCsv, MAX_IMPORT_ROWS, IMPORT_COLUMNS,
} from '../utils/stockImport'

const MODES = [
  { id: 'skip', label: 'Add new items only', hint: 'A SKU that is already in your inventory is left exactly as it is.' },
  { id: 'receive', label: 'Also add the quantity to existing items', hint: 'For a SKU that already exists, the quantity is received as new stock and recorded in its history. Nothing else about it changes.' },
]

const STATUS = {
  create: { label: 'New item', cls: 'bg-emerald-50 text-emerald-700' },
  receive: { label: 'Add stock', cls: 'bg-sky-50 text-sky-700' },
  skip: { label: 'Skipped', cls: 'bg-slate-100 text-slate-600' },
  error: { label: 'Problem', cls: 'bg-red-50 text-red-700' },
}

const newRequestId = () =>
  globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `imp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function Stat({ value, label, tone }) {
  const tones = {
    good: 'text-emerald-700', info: 'text-sky-700', muted: 'text-slate-600', bad: 'text-red-700',
  }
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-center">
      <div className={`text-xl font-semibold tabular-nums ${tones[tone] || 'text-slate-800'}`}>{value}</div>
      <div className="text-xs text-slate-500">{label}</div>
    </div>
  )
}

/**
 * Bulk stock import: download the template, fill it in, choose the file, check the preview, confirm.
 * The browser only READS the file; the server checks every row (twice: for the preview, then again when saving)
 * and saves everything or nothing. See backend/src/services/stockImport.js.
 */
export default function ImportStockModal({ open, onClose }) {
  const { units, categories, refreshCategories } = useInventory()
  const { isAdmin } = usePermissions()
  const fileInput = useRef(null)
  const [step, setStep] = useState('start') // start | preview | done
  const [mode, setMode] = useState('skip')
  const [file, setFile] = useState(null) // { fileName, rows, ignored }
  const [report, setReport] = useState(null) // the server's answer for the preview / the finished import
  const [busy, setBusy] = useState('') // '' | 'reading' | 'checking' | 'saving'
  const [error, setError] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [dragging, setDragging] = useState(false)
  const requestId = useRef(newRequestId())
  const runId = useRef(0) // a slow answer for an older file / mode must not overwrite a newer one

  useEffect(() => {
    if (!open) return
    setStep('start')
    setMode('skip')
    setFile(null)
    setReport(null)
    setBusy('')
    setError('')
    setShowAll(false)
    requestId.current = newRequestId()
  }, [open])

  const downloadTemplate = async (kind) => {
    try {
      if (kind === 'csv') {
        downloadBlob(new Blob([buildTemplateCsv()], { type: 'text/csv;charset=utf-8' }), 'stock-import-template.csv')
      } else {
        const blob = await buildTemplateXlsx({
          units: units.map((u) => ({ name: u.name, abbreviation: u.abbreviation })),
          categories,
        })
        downloadBlob(blob, 'stock-import-template.xlsx')
      }
    } catch (e) {
      setError(e?.message || 'Could not create the template')
    }
  }

  /** Ask the server to check the rows (nothing is saved). */
  const preview = useCallback(async (rows, fileName, useMode) => {
    const mine = ++runId.current
    setBusy('checking')
    setError('')
    try {
      const res = await api.importStock({ rows, mode: useMode, dryRun: true, fileName })
      if (mine !== runId.current) return
      setReport(res)
      setShowAll(!res.summary.errors)
      setStep('preview')
    } catch (e) {
      if (mine !== runId.current) return
      setError(e.message)
    } finally {
      if (mine === runId.current) setBusy('')
    }
  }, [])

  const chooseFile = async (f) => {
    if (!f || busy) return
    setError('')
    setBusy('reading')
    try {
      const parsed = await readImportFile(f)
      if (parsed.problem) {
        setBusy('')
        setError(parsed.problem)
        return
      }
      setFile(parsed)
      requestId.current = newRequestId() // a different file is a different batch
      await preview(parsed.rows, parsed.fileName, mode)
    } catch (e) {
      setError(e?.message || 'Could not read that file')
    } finally {
      setBusy((b) => (b === 'reading' ? '' : b))
    }
  }

  const changeMode = (m) => {
    if (m === mode || busy) return
    setMode(m)
    requestId.current = newRequestId()
    if (file) preview(file.rows, file.fileName, m)
  }

  const confirm = async () => {
    if (!file || !report?.canImport || busy) return
    setBusy('saving')
    setError('')
    try {
      const res = await api.importStock({ rows: file.rows, mode, fileName: file.fileName, requestId: requestId.current })
      await refreshCategories().catch((e) => console.error('Could not refresh the item list after importing', e))
      setReport(res)
      setStep('done')
      const { create, receive } = res.summary
      toast.success(
        [create ? `${plural(create, 'item')} added` : '', receive ? `stock added to ${plural(receive, 'existing item')}` : '']
          .filter(Boolean).join(', ') || 'Import finished'
      )
    } catch (e) {
      if (e.data?.rows) {
        // the server found problems this time (e.g. somebody added the same SKU meanwhile): show them like a preview
        setReport({ ...e.data, canImport: false })
        setStep('preview')
        setShowAll(false)
      }
      setError(e.message)
    } finally {
      setBusy('')
    }
  }

  const reset = () => {
    runId.current++
    setStep('start')
    setFile(null)
    setReport(null)
    setError('')
    setBusy('')
    if (fileInput.current) fileInput.current.value = ''
  }

  const rows = report?.rows || []
  const shown = useMemo(() => (showAll || !report?.summary.errors ? rows : rows.filter((r) => r.status === 'error')), [rows, showAll, report])
  const s = report?.summary

  return (
    <Modal open={open} onClose={onClose} title="Import stock" size="xl" busy={busy === 'saving'} dirty={step === 'preview' && !!report?.canImport}>
      <div className="space-y-4">
        {error && (
          <div className="notice-error flex items-start gap-2" role="alert">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {step === 'start' && (
          <>
            <section className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <h3 className="text-sm font-semibold text-slate-800">1. Get the template</h3>
              <p className="mt-1 text-sm text-slate-600">
                One item per row. Only <strong>Name</strong> and <strong>Category</strong> are needed for a new item. The Excel
                template has drop-downs, instructions and a list of your units and categories.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="btn-secondary" onClick={() => downloadTemplate('xlsx')}>
                  <FileSpreadsheet className="h-4 w-4" /> Download Excel template
                </button>
                <button type="button" className="btn-ghost" onClick={() => downloadTemplate('csv')}>
                  <FileType2 className="h-4 w-4" /> CSV template
                </button>
              </div>
              <p className="mt-3 text-xs text-slate-500">
                Columns: {IMPORT_COLUMNS.map((c) => c.label).join(', ')}. Up to {MAX_IMPORT_ROWS.toLocaleString()} rows per file.
              </p>
            </section>

            <section>
              <h3 className="text-sm font-semibold text-slate-800">2. If a SKU is already in your inventory</h3>
              <div className="mt-2 grid gap-2" role="radiogroup" aria-label="Existing items">
                {MODES.map((m) => (
                  <label
                    key={m.id}
                    className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors focus-within:ring-2 focus-within:ring-primary-500/40 ${
                      mode === m.id ? 'border-primary-600 bg-primary-50' : 'border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <input type="radio" name="import-mode" value={m.id} checked={mode === m.id} onChange={() => changeMode(m.id)} className="mt-1" />
                    <span>
                      <span className="block text-sm font-medium text-slate-800">{m.label}</span>
                      <span className="block text-xs text-slate-500">{m.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            </section>

            <section>
              <h3 className="text-sm font-semibold text-slate-800">3. Choose your filled-in file</h3>
              <div
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragging(true)
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragging(false)
                  chooseFile(e.dataTransfer.files?.[0])
                }}
                className={`mt-2 flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors ${
                  dragging ? 'border-primary-500 bg-primary-50' : 'border-slate-300 bg-white'
                }`}
              >
                {busy === 'reading' || busy === 'checking' ? (
                  <>
                    <Loader2 className="h-6 w-6 animate-spin text-primary-600" />
                    <p className="text-sm text-slate-600">{busy === 'reading' ? 'Reading the file…' : 'Checking every row…'}</p>
                  </>
                ) : (
                  <>
                    <Upload className="h-6 w-6 text-slate-400" aria-hidden="true" />
                    <p className="text-sm text-slate-600">Drop an Excel (.xlsx) or CSV file here, or</p>
                    <button type="button" className="btn-primary" onClick={() => fileInput.current?.click()}>
                      Choose file
                    </button>
                    <p className="text-xs text-slate-400">Nothing is saved yet – you check a preview first.</p>
                  </>
                )}
                <input
                  ref={fileInput}
                  type="file"
                  accept=".xlsx,.xlsm,.csv,.tsv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="sr-only"
                  aria-label="Choose the stock file to import"
                  onChange={(e) => {
                    chooseFile(e.target.files?.[0])
                    e.target.value = '' // choosing the same file again (after fixing it) must trigger a new read
                  }}
                />
              </div>
            </section>
          </>
        )}

        {step === 'preview' && report && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-slate-600">
                <span className="font-medium text-slate-800">{file?.fileName}</span> · {plural(s.total, 'row')} ·{' '}
                {mode === 'receive' ? 'adding quantities to existing items' : 'new items only'}
              </p>
              <button type="button" className="btn-ghost btn-sm" onClick={reset} disabled={!!busy}>
                <ArrowLeft className="h-4 w-4" /> Choose another file
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat value={s.create} label="new items" tone="good" />
              <Stat value={s.receive} label="stock to add" tone="info" />
              <Stat value={s.skipped} label="skipped" tone="muted" />
              <Stat value={s.errors} label="problems" tone={s.errors ? 'bad' : 'muted'} />
            </div>

            {s.errors > 0 ? (
              <div className="notice-error flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Nothing will be imported until {s.errors === 1 ? 'this row is' : 'these rows are'} fixed. Correct{' '}
                  {s.errors === 1 ? 'it' : 'them'} in your file, then choose the file again.
                </span>
              </div>
            ) : report.canImport ? (
              <div className="notice-success flex items-start gap-2">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Everything checks out. {s.create ? `${plural(s.create, 'new item')} will be added` : ''}
                  {s.create && s.receive ? ' and ' : ''}
                  {s.receive ? `stock will be added to ${plural(s.receive, 'existing item')}` : ''}.
                </span>
              </div>
            ) : (
              <div className="notice-warning flex items-start gap-2">
                <Info className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  There is nothing to import: every row is already in your inventory.
                  {mode === 'skip' ? ' To add their quantities as new stock, choose "Also add the quantity to existing items".' : ''}
                </span>
              </div>
            )}

            {report.newCategories?.length > 0 && (
              <p className="text-xs text-slate-500">
                New {report.newCategories.length === 1 ? 'category' : 'categories'} that will be created: {report.newCategories.join(', ')}
              </p>
            )}

            {s.errors > 0 && s.total > s.errors && (
              <label className="flex items-center gap-2 text-sm text-slate-600">
                <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
                Show all {s.total} rows (not only the problems)
              </label>
            )}

            <div className="max-h-[22rem] overflow-auto rounded-lg border border-slate-200">
              <table className="w-full min-w-[40rem] text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Row</th>
                    <th className="px-3 py-2 font-medium">Result</th>
                    <th className="px-3 py-2 font-medium">SKU</th>
                    <th className="px-3 py-2 font-medium">Name</th>
                    <th className="px-3 py-2 font-medium">Category</th>
                    <th className="px-3 py-2 text-right font-medium">Qty</th>
                    <th className="px-3 py-2 font-medium">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {shown.map((r) => {
                    const st = STATUS[r.status] || STATUS.skip
                    return (
                      <tr key={r.row} className={r.status === 'error' ? 'bg-red-50/40' : ''}>
                        <td className="px-3 py-2 tabular-nums text-slate-500">{r.row}</td>
                        <td className="px-3 py-2">
                          <span className={`badge ${st.cls}`}>{st.label}</span>
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-600">{r.sku}</td>
                        <td className="px-3 py-2 text-slate-800">{r.name}</td>
                        <td className="px-3 py-2 text-slate-600">{r.category}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                          {r.status === 'create' || r.status === 'receive' ? `${r.quantity}${r.unit ? ` ${r.unit}` : ''}` : ''}
                        </td>
                        <td className={`px-3 py-2 ${r.status === 'error' ? 'text-red-700' : 'text-slate-500'}`}>
                          {r.message}
                          {r.warnings?.map((w) => (
                            <span key={w} className="block text-amber-700">{w}</span>
                          ))}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="btn-secondary" onClick={onClose} disabled={busy === 'saving'}>Cancel</button>
              <button type="button" className="btn-primary" onClick={confirm} disabled={!report.canImport || !!busy}>
                {busy === 'saving' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                {busy === 'saving' ? 'Importing…' : `Import ${plural(s.create + s.receive, 'row')}`}
              </button>
            </div>
          </>
        )}

        {step === 'done' && report && (
          <div className="space-y-4 text-center">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50">
              <CheckCircle2 className="h-7 w-7 text-emerald-600" />
            </span>
            <div>
              <h3 className="text-base font-semibold text-slate-900">Import complete</h3>
              <p className="mt-1 text-sm text-slate-600">
                {report.summary.create ? `${plural(report.summary.create, 'new item')} added` : ''}
                {report.summary.create && report.summary.receive ? ' · ' : ''}
                {report.summary.receive ? `stock added to ${plural(report.summary.receive, 'existing item')}` : ''}
                {report.summary.skipped ? ` · ${plural(report.summary.skipped, 'row')} skipped` : ''}
              </p>
              {report.replayed && <p className="mt-1 text-xs text-slate-400">This file had already been imported a moment ago – it was not imported twice.</p>}
              {isAdmin && (
                <p className="mt-2 text-xs text-slate-500">
                  The import is recorded in the <Link to="/audit-log" className="text-primary-700 hover:underline">audit log</Link>.
                </p>
              )}
            </div>
            <div className="flex justify-center gap-2">
              <button type="button" className="btn-secondary" onClick={reset}>Import another file</button>
              <button type="button" className="btn-primary" onClick={onClose}>Done</button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
