import { useEffect, useMemo, useState } from 'react'
import { api } from '../utils/api'
import { downloadBlob, exportRowsToXLSX, exportToPDF } from '../utils/export'
import ExportButton from './ExportButton'
import ColumnPicker from './ColumnPicker'
import { getExportCatalog, loadSavedColumns, saveColumns } from '../utils/exportColumns'
import { highlightsForServerReport } from '../utils/highlight'

// Excel files are built in the browser from the server's rows; this is the most it asks for (CSV has no limit)
const XLSX_ROW_LIMIT = 100000

/**
 * A single Export button for a server-built export dataset (see backend services/exports.js).
 * It opens a dialog to pick the file type:
 *  - CSV is streamed by the server (complete data, no row limit).
 *  - Excel (.xlsx) is built from the same rows (up to 100,000 rows).
 *  - PDF is a downloadable report built from the same rows (capped by the server for speed).
 * `params` are the dataset's filters. `withRange` adds a date range to the dialog.
 * `columns` (default on) shows a Columns picker; the choice is remembered per report. With no choice made,
 * CSV contains every column (as before) and PDF uses the report's tidier default set.
 */
export default function ServerExportButtons({
  dataset, params = {}, title, withRange = false, rangeLabel, disabled = false, className = '', columns = true, compact = false,
}) {
  const [error, setError] = useState('')
  const [meta, setMeta] = useState(null) // { columnDefs, pdfDefault } from the catalogue
  const [chosen, setChosen] = useState(null) // null = not customised

  useEffect(() => {
    if (!columns) return undefined
    let live = true
    getExportCatalog()
      .then((list) => {
        const d = list.find((x) => x.id === dataset)
        if (!live || !d?.columnDefs) return // older server: no picker, exports work as before
        setMeta(d)
        setChosen(loadSavedColumns(dataset, d.columnDefs.map((c) => c.key)))
      })
      .catch(() => {}) // the picker is optional; exporting still works without it
    return () => { live = false }
  }, [dataset, columns])

  const allKeys = useMemo(() => meta?.columnDefs.map((c) => c.key) || [], [meta])
  const defaultFor = (fmt) => (fmt === 'pdf' && meta?.pdfDefault ? meta.pdfDefault : allKeys)
  // what the picker shows: the saved choice, else what a PDF would use (the stricter default)
  const shown = chosen || defaultFor('pdf')
  const update = (keys) => {
    const next = keys.length ? allKeys.filter((k) => keys.includes(k)) : allKeys // never allow an empty report
    setChosen(next)
    saveColumns(dataset, next)
  }
  const reset = () => {
    setChosen(null)
    saveColumns(dataset, null)
  }
  // `columns` query value: only sent when it narrows the report
  const columnParam = (fmt) => {
    const keys = chosen || (fmt === 'pdf' ? meta?.pdfDefault : null)
    return keys && keys.length < allKeys.length ? { columns: keys.join(',') } : {}
  }

  // Returns an error string to keep the dialog open (and show it); otherwise the dialog closes.
  const run = async (fmt, from, to) => {
    // with a date range in the dialog it comes from there; otherwise from the caller's params
    const range = withRange ? { from: from || undefined, to: to || undefined } : { from: params.from, to: params.to }
    setError('')
    try {
      if (fmt === 'csv') {
        const { blob, filename } = await api.downloadExport(dataset, { ...params, ...columnParam('csv'), ...(withRange ? range : {}) })
        downloadBlob(blob, filename || `${dataset}.csv`)
        return ''
      }
      const isXlsx = fmt === 'xlsx'
      const res = await api.getExportRows(dataset, {
        ...params,
        ...columnParam(isXlsx ? 'csv' : 'pdf'), // Excel carries every column, like CSV, unless the user picked some
        ...(withRange ? range : {}),
        ...(isXlsx ? { limit: XLSX_ROW_LIMIT } : {}),
      })
      if (!res.rows.length) return 'Nothing to export for these filters'
      const keys = res.columns.map((c) => c.key)
      const headers = res.columns.map((c) => c.label)
      const rows = res.rows.map((r) => keys.map((k) => r[k]))
      // colour what needs attention (low stock, open faults, returns...); never blocks the export
      const highlights = highlightsForServerReport(dataset, keys, rows)
      const meta = { fromDate: range.from, toDate: range.to, summary: res.overview, filters: res.filters, highlights, site: res.companyWide ? res.site : undefined }
      if (isXlsx) {
        if (!(await exportRowsToXLSX(title || res.title, headers, rows, dataset, meta))) return 'Could not create the Excel file. Try CSV instead.'
        if (res.truncated) setError(`Excel shows the first ${res.cap.toLocaleString()} rows. Use CSV for everything.`)
      } else {
        await exportToPDF(title || res.title, headers, rows, dataset, meta)
        if (res.truncated) setError(`PDF shows the first ${res.cap.toLocaleString()} rows. Use CSV for everything.`)
      }
      return ''
    } catch (e) {
      return e.message || 'Export failed'
    }
  }

  return (
    <div className={className} title={compact ? 'CSV and Excel have every column; PDF uses a compact set. Use Columns to choose your own.' : undefined}>
      <div className="flex flex-wrap items-center gap-2">
        <ExportButton
          title={`Export ${title || dataset}`}
          withRange={withRange}
          rangeLabel={rangeLabel}
          disabled={disabled}
          onExport={run}
          small={compact}
        />
        {columns && meta && (
          <ColumnPicker
            columns={meta.columnDefs}
            visible={shown}
            onChange={update}
            onReset={reset}
            onSelectAll={() => update(allKeys)}
            label={compact ? 'Columns' : 'Export columns'}
            small={compact}
          />
        )}
      </div>
      {compact ? null : chosen ? (
        <p className="mt-1.5 text-xs text-slate-400">
          Custom columns ({chosen.length} of {allKeys.length}) used for Excel, CSV and PDF.
        </p>
      ) : (
        meta?.pdfDefault && (
          <p className="mt-1.5 text-xs text-slate-400">
            CSV and Excel have every column; PDF uses a compact set. Use Export columns to choose your own.
          </p>
        )
      )}
      {error && <p role="alert" className="mt-1.5 text-xs text-red-600">{error}</p>}
    </div>
  )
}
