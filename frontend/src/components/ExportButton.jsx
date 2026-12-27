import { useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import ExportDialog from './ExportDialog'

/**
 * The one Export button used across the app. Clicking it opens a dialog to choose the file type
 * (Excel, CSV or PDF) and, with `withRange`, the date range.
 *
 *   onExport(format, from, to)   'xlsx' | 'csv' | 'pdf'; from / to are 'YYYY-MM-DD' or null (only set with withRange).
 *                                Return an error string (or a promise of one) to keep the dialog open and show it.
 *   small                        the compact size used in card headers
 *   hints                        optional per-type descriptions shown in the dialog, e.g. { csv: 'One row per person' }
 *   extra                        optional extra controls (e.g. a tick box) shown in the dialog
 *   scope                        optional lines shown in the dialog saying exactly what the file will contain
 *   label                        the button text; name what it exports ("Export issues") when a page has more than one
 */
export default function ExportButton({
  onExport, title = 'Export', withRange = false, rangeLabel, formats, hints, scope, extra, disabled = false, small = false,
  label = 'Export', busy = false, className = '',
}) {
  const [open, setOpen] = useState(false)
  const icon = small ? 'h-3.5 w-3.5' : 'h-4 w-4'
  return (
    <>
      <button
        type="button"
        className={`btn-secondary ${small ? 'btn-sm' : ''} ${className}`.trim()}
        disabled={disabled || busy}
        onClick={() => setOpen(true)}
        title={disabled ? undefined : `${title} – as Excel, CSV or PDF`}
      >
        {busy ? <Loader2 className={`${icon} animate-spin`} /> : <Download className={icon} />} {label}
      </button>
      <ExportDialog
        open={open}
        title={title}
        withRange={withRange}
        rangeLabel={rangeLabel}
        formats={formats}
        hints={hints}
        scope={scope}
        extra={extra}
        onClose={() => setOpen(false)}
        onConfirm={onExport}
      />
    </>
  )
}
