import { useState } from 'react'
import { NavLink } from 'react-router-dom'
import { BellRing, X } from 'lucide-react'
import { addDaysStr } from '../utils/occurredAt'

const read = (k) => { try { return localStorage.getItem(k) } catch { return null } }

/** The reminder above the page. Closing it hides it until tomorrow, or until the figures grow. */
export default function DueAlert({ siteKey, overdue, dueSoon }) {
  const key = `due-alert:${siteKey}`
  const today = addDaysStr(0)
  const [, redraw] = useState(0)
  if (!overdue && !dueSoon) return null
  const [day, o, s] = (read(key) || '').split('|')
  if (day === today && overdue <= Number(o) && dueSoon <= Number(s)) return null
  const close = () => {
    try { localStorage.setItem(key, `${today}|${overdue}|${dueSoon}`) } catch { /* private mode: stays visible */ }
    redraw((n) => n + 1)
  }
  return (
    <div role="status" className={`flex items-center gap-3 border-b px-4 py-2 text-sm lg:px-6 ${overdue ? 'border-red-200 bg-red-50 text-red-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
      <BellRing className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <strong>{[overdue && `${overdue} overdue`, dueSoon && `${dueSoon} due soon`].filter(Boolean).join(', ')}</strong> to be returned.
      </span>
      <NavLink to="/return?tab=due" className="font-medium underline">View</NavLink>
      <button type="button" aria-label="Hide until tomorrow" className="rounded p-1 opacity-60 hover:opacity-100" onClick={close}><X className="h-4 w-4" /></button>
    </div>
  )
}
