import { useEffect, useState } from 'react'
import { Download, FileSpreadsheet, FileText, FileType2, Loader2 } from 'lucide-react'
import { format, subDays, startOfMonth } from 'date-fns'
import Modal from './Modal'
import DateInput from './DateInput'

const iso = (d) => format(d, 'yyyy-MM-dd')

/** Every file type the app can export. `id` is what onConfirm receives. */
export const EXPORT_FORMATS = [
  { id: 'xlsx', label: 'Excel', ext: '.xlsx', hint: 'Microsoft Excel workbook', Icon: FileSpreadsheet },
  { id: 'csv', label: 'CSV', ext: '.csv', hint: 'Plain data file, opens anywhere', Icon: FileType2 },
  { id: 'pdf', label: 'PDF', ext: '.pdf', hint: 'Printable report', Icon: FileText },
]

const REMEMBER_KEY = 'ifs.exportFormat'
const readRemembered = () => {
  try {
    const v = localStorage.getItem(REMEMBER_KEY)
    return EXPORT_FORMATS.some((f) => f.id === v) ? v : null
  } catch {
    return null // storage can be blocked; the dialog still works
  }
}
const remember = (id) => {
  try {
    localStorage.setItem(REMEMBER_KEY, id)
  } catch {
    /* not important */
  }
}

/**
 * The pop-up behind every Export button: choose the file type (Excel, CSV or PDF) and, where the report
 * has dates, the date range.
 *
 *   onConfirm(format, from, to)   format is 'xlsx' | 'csv' | 'pdf'; from / to are 'YYYY-MM-DD' or null.
 *                                 May return an error string (or a promise of one) to keep the dialog open.
 *   withRange                     show the date-range controls (rangeLabel names the date being filtered)
 *   formats                       limit the choices, e.g. ['xlsx', 'csv']; default is all three
 *   hints                         optional per-type description that replaces the generic one, e.g. { csv: 'One row per person' }
 *   extra                         optional controls of the caller's own, shown under the file types
 *   scope                         optional list of short lines saying exactly what the file will contain
 *                                 (e.g. ['37 issue entries', 'Search: \"tape\"']), shown above the file types
 */
export default function ExportDialog({
  open, title = 'Export', withRange = false, rangeLabel = 'Date range', formats, hints, scope, extra, onClose, onConfirm,
}) {
  const choices = EXPORT_FORMATS.filter((f) => !formats || formats.includes(f.id))
  const [fmt, setFmt] = useState(choices[0]?.id)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    const saved = readRemembered()
    setFmt(choices.some((c) => c.id === saved) ? saved : choices[0]?.id)
    setFrom('')
    setTo('')
    setError('')
    setBusy(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const today = new Date()
  const presets = [
    { label: 'All time', from: '', to: '' },
    { label: 'Today', from: iso(today), to: iso(today) },
    { label: 'Last 7 days', from: iso(subDays(today, 6)), to: iso(today) },
    { label: 'Last 30 days', from: iso(subDays(today, 29)), to: iso(today) },
    { label: 'This month', from: iso(startOfMonth(today)), to: iso(today) },
  ]

  const submit = async () => {
    if (busy || !fmt) return
    if (withRange && from && to && from > to) {
      setError('"From" date must be on or before the "To" date.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const result = await onConfirm(fmt, withRange ? from || null : null, withRange ? to || null : null)
      if (typeof result === 'string' && result) {
        setError(result)
        return
      }
      remember(fmt)
      onClose()
    } catch (e) {
      setError(e?.message || 'Export failed')
    } finally {
      setBusy(false)
    }
  }

  const chosen = choices.find((c) => c.id === fmt)
  const scopeLines = (Array.isArray(scope) ? scope : [scope]).filter((l) => typeof l === 'string' && l.trim())

  return (
    <Modal open={open} onClose={onClose} title={title} size="sm" busy={busy}>
      <div
        className="space-y-4"
        onKeyDown={(e) => {
          // Enter on a file-type option exports (radios do not submit on their own)
          if (e.key === 'Enter' && e.target?.type === 'radio') {
            e.preventDefault()
            submit()
          }
        }}
      >
        {scopeLines.length > 0 && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5" data-testid="export-scope">
            <p className="text-xs font-medium uppercase text-slate-400">This file will contain</p>
            <ul className="mt-1 space-y-0.5 text-sm text-slate-700">
              {scopeLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}

        <fieldset>
          <legend className="mb-2 text-sm font-medium text-slate-700">File type</legend>
          <div className="grid gap-2" role="radiogroup" aria-label="File type">
            {choices.map(({ id, label, ext, hint, Icon }) => {
              const active = fmt === id
              return (
                <label
                  key={id}
                  className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors focus-within:ring-2 focus-within:ring-primary-500/40 ${
                    active ? 'border-primary-600 bg-primary-50' : 'border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="export-format"
                    value={id}
                    checked={active}
                    onChange={() => {
                      setFmt(id)
                      setError('')
                    }}
                    className="sr-only"
                  />
                  <span
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                      active ? 'bg-primary-600 text-white' : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block text-sm font-semibold ${active ? 'text-primary-700' : 'text-slate-800'}`}>
                      {label} <span className="font-normal text-slate-400">({ext})</span>
                    </span>
                    <span className="block text-xs text-slate-500">{hints?.[id] || hint}</span>
                  </span>
                  <span
                    aria-hidden="true"
                    className={`h-4 w-4 shrink-0 rounded-full border-2 ${
                      active ? 'border-primary-600 bg-primary-600 ring-2 ring-inset ring-white' : 'border-slate-300'
                    }`}
                  />
                </label>
              )
            })}
          </div>
        </fieldset>

        {extra}

        {withRange && (
          <>
            <div>
              <p className="mb-2 text-sm font-medium text-slate-700">{rangeLabel}</p>
              <div className="flex flex-wrap gap-1.5">
                {presets.map((p) => {
                  const active = from === p.from && to === p.to
                  return (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => {
                        setFrom(p.from)
                        setTo(p.to)
                        setError('')
                      }}
                      className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                        active
                          ? 'border-primary-600 bg-primary-50 text-primary-700'
                          : 'border-slate-300 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {p.label}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-slate-500">
                From
                <DateInput
                  wrapperClassName="mt-1"
                  value={from}
                  onChange={(e) => {
                    setFrom(e.target.value)
                    setError('')
                  }}
                />
              </label>
              <label className="block text-xs font-medium text-slate-500">
                To
                <DateInput
                  wrapperClassName="mt-1"
                  value={to}
                  onChange={(e) => {
                    setTo(e.target.value)
                    setError('')
                  }}
                />
              </label>
            </div>
            <p className="-mt-2 text-xs text-slate-400">Leave both blank to export everything.</p>
          </>
        )}

        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</p>}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={submit} disabled={busy || !fmt}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            {busy ? 'Preparing…' : `Export${chosen ? ` ${chosen.label}` : ''}`}
          </button>
        </div>
      </div>
    </Modal>
  )
}
