import { AlertOctagon, AlertTriangle, CheckCircle2, Info, Wand2 } from 'lucide-react'
import { countLevels } from '../../utils/activationSheet'

const LEVELS = {
  error: { icon: AlertOctagon, cls: 'bg-red-50 text-red-800 ring-red-200', label: 'Will go wrong as written' },
  warn: { icon: AlertTriangle, cls: 'bg-amber-50 text-amber-800 ring-amber-200', label: 'Probably forgotten' },
  info: { icon: Info, cls: 'bg-slate-50 text-slate-700 ring-slate-200', label: 'Worth knowing' },
}

// which form section each check belongs to (first match wins)
const WHERE = [
  [/^(no-spaces|no-entrances)/, 'spaces-and-entrances'],
  [/^(power|staff|no-staff)/, 'call-times-and-power'],
  [/^(setup|overnight|no-teardown|teardown)/, 'set-up-and-tear-down'],
  [/^(no-security|no-parking|layout|external|no-sec|sec-|no-briefing|briefing)/, 'security'],
  [/^(no-tech|no-vendor|no-chairs|no-tables|seats|chairs)/, 'technical-services-tables-and-chairs'],
  [/^(no-contact|phone|unauthorised|auth|short)/, 'contact-sign-off-and-notes'],
]
const jump = (id) => {
  const section = WHERE.find(([re]) => re.test(id))?.[1] || 'event'
  const el = document.querySelector(`[data-testid="sheet-section-${section}"]`)
  el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  el?.querySelector('input, select, textarea')?.focus({ preventScroll: true })
}

/** The sheet's checks. `onFix(issue)` applies an issue's suggested fix to the form (the person still has to save). */
export default function Issues({ issues, onFix, compact = false }) {
  const c = countLevels(issues)
  if (!issues.length) {
    return (
      <p className="flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800 ring-1 ring-emerald-200" data-testid="sheet-issues-clear">
        <CheckCircle2 className="h-4 w-4 shrink-0" /> Nothing to flag. The sheet is complete and consistent.
      </p>
    )
  }
  return (
    <div className="space-y-3" data-testid="sheet-issues">
      <p className="text-sm text-slate-600">
        <b className="text-red-700">{c.error}</b> to fix · <b className="text-amber-700">{c.warn}</b> to confirm · <b className="text-slate-700">{c.info}</b> for information
      </p>
      {['error', 'warn', 'info'].map((level) => {
        const rows = issues.filter((i) => i.level === level)
        if (!rows.length || (compact && level === 'info')) return null
        const { icon: Icon, cls, label } = LEVELS[level]
        return (
          <div key={level}>
            <p className="eyebrow mb-1.5">{label}</p>
            <ul className="space-y-1.5">
              {rows.map((i) => (
                <li key={i.id} className={`rounded-lg p-2.5 text-sm ring-1 ${cls}`} data-testid={`issue-${i.id}`}>
                  <span className="flex items-start gap-2"><Icon className="mt-0.5 h-4 w-4 shrink-0" /><span>{i.text}</span></span>
                  {onFix && (
                    <button type="button" className="mt-1 ml-6 mr-2 text-xs font-medium underline" onClick={() => jump(i.id)}>Go to field</button>
                  )}
                  {i.fix && onFix && (
                    <button type="button" className="btn-secondary btn-sm mt-2 ml-6" onClick={() => onFix(i)}><Wand2 className="h-3.5 w-3.5" /> {i.fix.label}</button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </div>
  )
}
