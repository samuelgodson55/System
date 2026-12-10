import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Compass, Home, Package, ArrowLeft, ShieldAlert, SearchX } from 'lucide-react'
import { usePageTitle } from '../hooks/usePageTitle'

function Shell({ icon: Icon, tone, title, children }) {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center py-12 text-center sm:py-20">
      <span className={`mb-5 flex h-16 w-16 items-center justify-center rounded-2xl ${tone}`}>
        <Icon className="h-8 w-8" aria-hidden="true" />
      </span>
      <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
      {children}
    </div>
  )
}

/** Shown for an address that does not exist. Tells the person what was asked for and offers ways forward. */
export function NotFound() {
  const location = useLocation()
  const navigate = useNavigate()
  usePageTitle('Page not found')
  const canGoBack = (window.history.state?.idx ?? 0) > 0
  return (
    <Shell icon={Compass} tone="bg-primary-50 text-primary-600" title="We couldn’t find that page">
      <p className="mt-2 text-sm text-slate-500">
        The address <code className="break-all rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-700">{location.pathname}</code>{' '}
        doesn’t exist. The link may be old or mistyped.
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <Link to="/" className="btn-primary"><Home className="h-4 w-4" /> Dashboard</Link>
        <Link to="/inventory" className="btn-secondary"><Package className="h-4 w-4" /> Inventory</Link>
        {canGoBack && (
          <button type="button" className="btn-ghost" onClick={() => navigate(-1)}>
            <ArrowLeft className="h-4 w-4" /> Go back
          </button>
        )}
      </div>
    </Shell>
  )
}

/** Shown when a signed-in person opens an administrator-only screen. */
export function AccessDenied() {
  usePageTitle('No access')
  return (
    <Shell icon={ShieldAlert} tone="bg-amber-50 text-amber-600" title="This page is for administrators">
      <p className="mt-2 text-sm text-slate-500">
        Your account doesn’t have access to this screen. If you think it should, ask an administrator.
      </p>
      <div className="mt-6">
        <Link to="/" className="btn-primary"><Home className="h-4 w-4" /> Back to the dashboard</Link>
      </div>
    </Shell>
  )
}

/** A record (item, event) that is missing, deleted, or belongs to another site. */
export function RecordNotFound({ what, listPath, listLabel }) {
  usePageTitle(`${what} not found`)
  return (
    <Shell icon={SearchX} tone="bg-slate-100 text-slate-500" title={`${what} not found`}>
      <p className="mt-2 text-sm text-slate-500">
        It may have been deleted, or it belongs to a different site. If you work across several sites, check the site
        selector at the top of the screen.
      </p>
      <div className="mt-6">
        <Link to={listPath} className="btn-primary"><ArrowLeft className="h-4 w-4" /> {listLabel}</Link>
      </div>
    </Shell>
  )
}
