import { Link } from 'react-router-dom'
import { Ban, CheckCircle2, HelpCircle, PackageCheck, PackageX, Wrench, Pencil, RotateCcw, Trash2, User } from 'lucide-react'
import { formatDateTime } from '../utils/format'
import { faultTarget, resolutionLabel, isLost, isReturned } from '../utils/faultKinds'

const LOST_STYLE = {
  missing: { tone: 'border-rose-200 bg-rose-50/40', badge: 'bg-rose-100 text-rose-700', Icon: PackageX, label: 'Missing' },
  unaccounted: { tone: 'border-violet-200 bg-violet-50/40', badge: 'bg-violet-100 text-violet-700', Icon: HelpCircle, label: 'Unaccounted' },
}

/**
 * One record of the register, with its actions: a fault, a missing item / kit piece, or an unaccounted one.
 * `showItem` links to the item (used on the register page).
 * A missing / unaccounted record is closed with "Return", which also covers writing it off or recording it in error.
 */
export default function FaultCard({ fault: f, showItem = false, isAdmin = false, onEdit, onResolve, onReopen, onDelete }) {
  const open = f.status === 'open'
  const lost = isLost(f.kind)
  const style = LOST_STYLE[f.kind]
  const bad = f.usability === 'unusable'
  const tone = !open ? 'border-slate-200 bg-white' : lost ? style.tone : bad ? 'border-red-200 bg-red-50/40' : 'border-amber-200 bg-amber-50/40'
  const returned = !open && isReturned(f.resolution)
  return (
    <div className={`rounded-lg border p-3 sm:p-4 ${tone}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {showItem ? (
              <Link to={`/inventory/${f.itemId}`} className="font-medium text-primary-600 hover:underline">{faultTarget(f)}</Link>
            ) : (
              f.componentName && <span className="font-medium">{f.componentName}</span>
            )}
            <span className="font-mono text-xs text-slate-400">{f.sku}</span>
            {lost && (
              <span className={`badge ${open ? style.badge : 'bg-slate-100 text-slate-600'}`}><style.Icon className="mr-1 h-3 w-3" /> {style.label}</span>
            )}
            {open ? (
              !lost && (bad ? (
                <span className="badge bg-red-100 text-red-700"><Ban className="mr-1 h-3 w-3" /> Out of service</span>
              ) : (
                <span className="badge bg-amber-100 text-amber-800"><CheckCircle2 className="mr-1 h-3 w-3" /> Usable with fault</span>
              ))
            ) : (
              <span className="badge bg-green-100 text-green-700">
                {returned && <PackageCheck className="mr-1 h-3 w-3" />}
                {lost ? '' : 'Resolved · '}{resolutionLabel(f.resolution, f.kind)}
              </span>
            )}
            <span className="text-xs text-slate-500">
              {f.quantityAffected} {f.unit} {lost ? (open ? 'still out' : returned ? 'returned' : 'affected') : 'affected'}
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-800">{f.description}</p>
          {f.workaround && (
            <p className="mt-1 flex items-start gap-1.5 text-sm text-amber-900">
              <Wrench className="mt-0.5 h-3.5 w-3.5 shrink-0" /> <span><strong>How to use it:</strong> {f.workaround}</span>
            </p>
          )}
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 text-xs text-slate-400">
            <span>{lost ? 'Noted' : 'Reported'} {formatDateTime(f.reportedAt)} by {f.reportedBy || 'unknown'}</span>
            {f.foundWith && <span className="flex items-center gap-1"><User className="h-3 w-3" /> {lost ? 'Last seen: ' : ''}{f.foundWith}</span>}
          </p>
          {(f.stockHeld > 0 || f.stockReturned > 0) && (
            <p className="mt-0.5 text-xs font-medium text-slate-500">
              Stock: {[f.stockHeld > 0 && `${f.stockHeld} ${f.unit} taken off`, f.stockReturned > 0 && `${f.stockReturned} ${f.unit} added back`].filter(Boolean).join(' · ')}
            </p>
          )}
          {!open && (
            <p className="mt-0.5 text-xs text-slate-400">
              {returned ? 'Returned' : 'Closed'} {formatDateTime(f.resolvedAt)} by {f.resolvedBy || 'unknown'}
              {f.returnedBy ? ` · brought back by ${f.returnedBy}` : ''}
              {f.resolutionNotes ? ` · ${f.resolutionNotes}` : ''}
            </p>
          )}
        </div>
        <div className="flex gap-1.5 border-t border-slate-200/70 pt-3 sm:flex-wrap sm:border-0 sm:pt-0">
          {open ? (
            <>
              <button className="btn-secondary flex-1 px-3 py-1.5 text-xs sm:flex-none" onClick={() => onEdit?.(f)}><Pencil className="h-3.5 w-3.5" /> Edit</button>
              <button className="btn-primary flex-1 px-3 py-1.5 text-xs sm:flex-none" onClick={() => onResolve?.(f)}>
                {lost ? <><PackageCheck className="h-3.5 w-3.5" /> Return</> : <><CheckCircle2 className="h-3.5 w-3.5" /> Resolve</>}
              </button>
            </>
          ) : (
            <button className="btn-secondary flex-1 px-3 py-1.5 text-xs sm:flex-none" onClick={() => onReopen?.(f)}><RotateCcw className="h-3.5 w-3.5" /> Reopen</button>
          )}
          {isAdmin && (
            <button className="btn-ghost px-3 py-1.5 text-xs text-red-600" title="Delete record" aria-label="Delete record" onClick={() => onDelete?.(f)}><Trash2 className="h-3.5 w-3.5" /></button>
          )}
        </div>
      </div>
    </div>
  )
}
