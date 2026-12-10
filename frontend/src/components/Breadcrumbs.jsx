import { Fragment } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'

/** "Dashboard › Inventory › Cordless Drill" - every earlier step is a real link (middle-click / copy works). */
export default function Breadcrumbs({ trail }) {
  if (!trail || trail.length < 2) return null
  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1 text-sm text-slate-500">
        {trail.map((c, i) => (
          <Fragment key={`${c.label}-${i}`}>
            {i > 0 && <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-slate-300 sm:block" aria-hidden="true" />}
            <li className={`min-w-0 ${i < trail.length - 1 ? 'hidden shrink-0 sm:block' : ''}`}>
              {c.to ? (
                <Link to={c.to} className="rounded hover:text-slate-800 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-500">
                  {c.label}
                </Link>
              ) : (
                <span aria-current="page" className="block truncate font-medium text-slate-700" title={c.label}>
                  {c.label}
                </span>
              )}
            </li>
          </Fragment>
        ))}
      </ol>
    </nav>
  )
}
