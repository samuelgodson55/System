import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom'
import {
  LayoutDashboard,
  Package,
  ArrowDownToLine,
  ArrowUpFromLine,
  RotateCcw,
  CalendarDays,
  Ruler,
  Calendar,
  LogOut,
  ArrowLeft,
  Home,
  Menu,
  X,
  Database,
  Settings,
  UserCircle,
  MapPin,
  FileDown,
  AlertTriangle,
  ClipboardCheck,
  Users,
  Store,
  ChevronDown,
  Search,
  ClipboardList,
  ScrollText,
  Building2,
  Compass,
  Recycle,
  FileText,
} from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useBranding } from '../context/BrandingContext'
import { useSite } from '../context/SiteContext'
import { useFaultSummary } from '../utils/faults'
import { PageMetaContext } from '../hooks/usePageTitle'
import { breadcrumbsFor, matchRoute, parentPath } from '../utils/navigation'
import Breadcrumbs from './Breadcrumbs'
import RouteEffects from './RouteEffects'
import ErrorBoundary from './ErrorBoundary'
import UndoBanners from './UndoBanners'
import DueAlert from './DueAlert'
import { useDueReminders } from '../hooks/useDueReminders'
import { canOperateStock } from '../utils/permissions'
import Toaster from './Toaster'
import { PageSkeleton } from './Skeleton'
import { useInventory } from '../context/InventoryContext'
import { useTour } from './Tour'
import CommandPalette, { isMac, useCommandPaletteHotkeys } from './CommandPalette'
import { canSeeRoute } from '../utils/permissions'
import { api } from '../utils/api'
import { useStackedTables } from '../hooks/useStackedTables'

// The menu is grouped by what the person is trying to do, so it reads as a short list of sections
// instead of one long column of sixteen links.
const navGroups = [
  {
    label: null,
    items: [{ to: '/', icon: LayoutDashboard, label: 'Dashboard' }],
  },
  {
    label: 'Stock',
    items: [
      { to: '/inventory', icon: Package, label: 'Inventory' },
      { to: '/receive', icon: ArrowDownToLine, label: 'Receive Stock', stockOperatorOnly: true },
      { to: '/issue', icon: ArrowUpFromLine, label: 'Issue Stock', stockOperatorOnly: true },
      { to: '/return', icon: RotateCcw, label: 'Return Stock', stockOperatorOnly: true, badge: 'due' },
      { to: '/stock-count', icon: ClipboardCheck, label: 'Stock Count' },
      { to: '/faults', icon: AlertTriangle, label: 'Faults & Missing', badge: 'faults' },
      { to: '/recovered-parts', icon: Recycle, label: 'Recovered Parts', needsTracking: true, badge: 'recovered' },
    ],
  },
  {
    label: 'Events',
    items: [
      { to: '/events', icon: Calendar, label: 'Events' },
      { to: '/planner', icon: ClipboardList, label: 'Event Planner', tag: 'Beta', hideFromManager: true },
      { to: '/activation', icon: FileText, label: 'Activation Sheets', hideFromManager: true },
    ],
  },
  {
    label: 'Reports',
    items: [
      { to: '/daily-issues', icon: CalendarDays, label: 'Daily Issues' },
      { to: '/department-history', icon: Building2, label: 'Department History' },
      { to: '/exports', icon: FileDown, label: 'Reports & Exports' },
    ],
  },
  {
    label: 'Setup',
    items: [
      { to: '/units', icon: Ruler, label: 'Units', hideFromManager: true },
      { to: '/sites', icon: Store, label: 'Sites', adminOnly: true },
      { to: '/users', icon: Users, label: 'Users', adminOnly: true },
      { to: '/audit-log', icon: ScrollText, label: 'Audit Log', adminOnly: true },
      { to: '/backups', icon: Database, label: 'Backups', adminOnly: true },
      { to: '/settings', icon: Settings, label: 'Settings', adminOnly: true },
    ],
  },
]

// Thumb-reach bar for phones and small tablets: the four things done most, plus the full menu.
// Entries follow the same permission rules as the side menu.
const bottomTabs = [
  { to: '/', icon: LayoutDashboard, label: 'Home' },
  { to: '/inventory', icon: Package, label: 'Inventory' },
  { to: '/issue', icon: ArrowUpFromLine, label: 'Issue', stockOperatorOnly: true },
  { to: '/return', icon: RotateCcw, label: 'Return', stockOperatorOnly: true },
  { to: '/events', icon: Calendar, label: 'Events' },
]

export default function Layout() {
  const { user, logout } = useAuth()
  const { companyName, siteLocation: brandingSite, displayName } = useBranding()
  const { sites, activeSite, activeSiteId, siteKey, canSwitch, switchSite, ready: siteReady } = useSite()
  // the site being worked in replaces the old free-text "site location" wherever it was shown
  const siteLocation = activeSite?.name || brandingSite
  const faultSummary = useFaultSummary()
  const { pendingWrites, categoryRecords, items } = useInventory()
  const due = useDueReminders(canOperateStock(user?.role), siteKey, items)
  // the Recovered Parts entry appears once a category is marked as recovered parts (administrators always see it, to set it up)
  const hasTrackedCategory = categoryRecords.some((c) => c.trackReturns)
  const { startTour } = useTour()
  const navigate = useNavigate()
  const location = useLocation()
  const isHome = location.pathname === '/'
  // Badge on the menu entry: items that have had a recovered part waiting 30+ days. One small request, repeated at most
  // once a minute while people move between screens, and only when the entry is visible at all.
  const [overdueParts, setOverdueParts] = useState({ overdueItems: 0, oldestDays: 0 })
  const partsCheckedAt = useRef({ key: '', at: 0 })
  useEffect(() => {
    const force = () => { partsCheckedAt.current = { key: '', at: 0 }; setPartsTick((n) => n + 1) }
    window.addEventListener('recovered-parts-changed', force)
    return () => window.removeEventListener('recovered-parts-changed', force)
  }, [])
  const [partsTick, setPartsTick] = useState(0)
  // Only the newest request may set the badge. (Cancelling in the effect's cleanup would drop the answer whenever the person
  // moved to another screen while it was on its way, and the one-minute throttle below would then skip the next request.)
  const partsRequest = useRef(0)
  useEffect(() => {
    if (!hasTrackedCategory) return
    const key = `${activeSiteId || ''}`
    const last = partsCheckedAt.current
    if (last.key === key && Date.now() - last.at < 60_000) return
    partsCheckedAt.current = { key, at: Date.now() }
    const mine = ++partsRequest.current
    api.getReplacedPartsSummary()
      .then((s) => { if (mine === partsRequest.current) setOverdueParts({ overdueItems: s.overdueItems || 0, oldestDays: s.oldestDays || 0 }) })
      .catch(() => { if (mine === partsRequest.current) partsCheckedAt.current = { key: '', at: 0 } }) // purely informational; try again on the next screen
  }, [hasTrackedCategory, activeSiteId, location.pathname, partsTick])
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const mainRef = useRef(null)
  useStackedTables(mainRef, location.pathname)

  // the phone menu closes on its own when the screen changes or Escape is pressed
  useEffect(() => { setSidebarOpen(false) }, [location.pathname])
  useEffect(() => {
    if (!sidebarOpen) return undefined
    const onKey = (e) => { if (e.key === 'Escape') setSidebarOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sidebarOpen])

  // global search: "/" or Ctrl/⌘+K from anywhere
  const [searchOpen, setSearchOpen] = useState(false)
  const toggleSearch = useCallback((force) => setSearchOpen((o) => (typeof force === 'boolean' ? force : !o)), [])
  const closeSearch = useCallback(() => setSearchOpen(false), [])
  useCommandPaletteHotkeys(toggleSearch, searchOpen)

  // a screen can name itself (the item / event being viewed) for the tab title and breadcrumbs
  const [pageLabel, setPageLabel] = useState(null)
  const setLabel = useCallback((l) => setPageLabel(l), [])
  const metaValue = useMemo(() => ({ setLabel }), [setLabel])
  const route = matchRoute(location.pathname)
  const screenTitle = pageLabel || route?.title || ''
  const trail = useMemo(() => breadcrumbsFor(location.pathname, pageLabel), [location.pathname, pageLabel])

  // Back = the browser's Back when the person came from another screen of this app; otherwise
  // (link opened in a new tab, bookmark) go UP one level instead of doing nothing or leaving the app.
  const goBack = () => {
    const hasInAppHistory = (window.history.state?.idx ?? 0) > 0
    if (hasInAppHistory) navigate(-1)
    else navigate(parentPath(location.pathname), { replace: true })
  }

  const handleLogout = () => {
    // go to the login page first (flagged as deliberate) so signing out never "remembers" this page as a return target
    navigate('/login', { replace: true, state: { signedOut: true } })
    logout()
  }

  // browser tab: "Item name · Company" so tabs and history entries are recognisable
  useEffect(() => {
    document.title = screenTitle ? `${screenTitle} · ${displayName}` : displayName
  }, [screenTitle, displayName])

  return (
    <PageMetaContext.Provider value={metaValue}>
    <div className="app-shell safe-x flex overflow-hidden">
      <a
        href="#main-content"
        onClick={(e) => {
          e.preventDefault()
          mainRef.current?.focus()
        }}
        className="sr-only z-[60] rounded-lg bg-white px-4 py-2 text-sm font-medium text-primary-700 shadow focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to main content
      </a>
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[1px] lg:hidden" aria-hidden="true"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col overscroll-contain lg:w-64 bg-slate-900 text-white transition-transform lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 shrink-0 items-center gap-2 border-b border-slate-800 px-5 pt-[env(safe-area-inset-top)]">
          <Link to="/" onClick={() => setSidebarOpen(false)} className="flex min-w-0 items-center gap-2 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-400" aria-label={`${displayName} – dashboard`}>
          <Package className="h-7 w-7 shrink-0 text-primary-400" />
          <div className="min-w-0">
            <span className="block truncate text-lg font-semibold leading-tight tracking-tight" title={displayName}>
              {displayName}
            </span>
            {companyName && (
              <span className="block text-[11px] leading-tight text-slate-400">Inventory</span>
            )}
          </div>
          </Link>
          <button
            className="ml-auto rounded-lg p-2 hover:bg-slate-800 lg:hidden"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close menu"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav aria-label="Main" className="flex-1 overflow-y-auto px-3 py-4">
          {navGroups
            .map((g) => ({
              ...g,
              items: g.items.filter((item) => {
                // admin-only screens, and issue / receive / return (managers view and approve, they do not move stock)
                if (item.needsTracking && !hasTrackedCategory && user?.role !== 'admin') return false
                return canSeeRoute(item, user?.role)
              }),
            }))
            .filter((g) => g.items.length > 0)
            .map((group, gi) => (
              <div key={group.label || 'top'} className={gi > 0 ? 'mt-5' : ''}>
                {group.label && (
                  <p className="mb-1.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{group.label}</p>
                )}
                <ul className="space-y-0.5">
                  {group.items.map(({ to, icon: Icon, label, badge, tag }) => (
                    <li key={to}>
                      <NavLink
                        to={to}
                        end={to === '/'}
                        onClick={() => setSidebarOpen(false)}
                        className={({ isActive }) =>
                          `group relative flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm lg:py-2 font-medium transition-colors ${
                            isActive
                              ? 'bg-slate-800 text-white before:absolute before:inset-y-1.5 before:left-0 before:w-1 before:rounded-full before:bg-primary-400'
                              : 'text-slate-400 hover:bg-slate-800/60 hover:text-white'
                          }`
                        }
                      >
                        <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                        <span className="truncate">{label}</span>
                        {tag && <span className="rounded bg-amber-400/90 px-1.5 py-0.5 text-[10px] font-semibold uppercase leading-none text-slate-900">{tag}</span>}
                        {badge === 'recovered' && overdueParts.overdueItems > 0 && (
                          <span
                            className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${overdueParts.oldestDays >= 90 ? 'bg-red-500 text-white' : 'bg-amber-400 text-slate-900'}`}
                            title={`${overdueParts.overdueItems} item${overdueParts.overdueItems === 1 ? '' : 's'} waiting 30 days or more for a decision or action`}
                          >
                            {overdueParts.overdueItems}
                          </span>
                        )}
                        {badge === 'due' && due.overdue + due.dueSoon > 0 && (
                          <span title={`${due.overdue} overdue, ${due.dueSoon} due soon`}
                            className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${due.overdue ? 'bg-red-500 text-white' : 'bg-amber-400 text-slate-900'}`}>
                            {due.overdue + due.dueSoon}
                          </span>
                        )}
                        {badge === 'faults' && faultSummary.open > 0 && (
                          <span title={[faultSummary.faults && `${faultSummary.faults} faulty`, faultSummary.missing && `${faultSummary.missing} missing`, faultSummary.unaccounted && `${faultSummary.unaccounted} unaccounted`].filter(Boolean).join(' · ')}
                            className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${faultSummary.unusable > 0 || faultSummary.missing > 0 ? 'bg-red-500 text-white' : 'bg-amber-400 text-slate-900'}`}>
                            {faultSummary.open}
                          </span>
                        )}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
        </nav>

        <div className="border-t border-slate-800 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {siteLocation && (
            <p className="mb-3 flex items-center gap-1.5 px-1 text-xs text-slate-400">
              <MapPin className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate" title={siteLocation}>{siteLocation}</span>
            </p>
          )}
          <NavLink
            to="/profile"
            onClick={() => setSidebarOpen(false)}
            className={({ isActive }) =>
              `mb-2 flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-slate-800 ${isActive ? 'bg-slate-800' : ''}`
            }
            title="Edit my profile"
          >
            <UserCircle className="h-8 w-8 shrink-0 text-slate-400" />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{user?.name}</p>
              <p className="truncate text-xs text-slate-400">
                @{user?.username} · <span className="capitalize">{user?.role}</span>
              </p>
            </div>
          </NavLink>
          <button
            type="button"
            onClick={() => {
              setSidebarOpen(false)
              startTour()
            }}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-300 hover:bg-slate-800 hover:text-white"
          >
            <Compass className="h-4 w-4" />
            Take the tour
          </button>
          <button
            onClick={handleLogout}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-300 hover:bg-slate-800 hover:text-white"
          >
            <LogOut className="h-4 w-4" />
            Sign out
          </button>
        </div>
      </aside>

      <div className="flex flex-1 flex-col overflow-hidden">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b sm:gap-3 border-slate-200 bg-white px-4 lg:px-6">
          <button
            className="rounded-lg p-2 hover:bg-slate-100 lg:hidden"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </button>
          {!isHome && (
            <button
              onClick={goBack}
              className="flex items-center gap-1.5 rounded-lg p-2 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 sm:px-2.5 sm:py-1.5"
              title="Go back"
              aria-label="Go back"
            >
              <ArrowLeft className="h-4 w-4" /> <span className="hidden sm:inline">Back</span>
            </button>
          )}
          {trail.length > 2 ? (
            <Breadcrumbs trail={trail} />
          ) : (
            <p className="hidden min-w-0 truncate text-sm font-medium text-slate-500 sm:block">
              {companyName ? companyName : 'Local Inventory Manager'}
              {siteLocation && <span className="font-normal text-slate-400"> · {siteLocation}</span>}
            </p>
          )}
          <div className="ml-auto flex min-w-0 items-center gap-2">
            {pendingWrites > 0 && (
              <span role="status" className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600" title="Your last change is still being saved. Please keep this page open.">
                <span className="h-3 w-3 animate-spin rounded-full border-2 border-primary-500 border-t-transparent" aria-hidden="true" />
                <span className="hidden sm:inline">Saving…</span>
                <span className="sr-only sm:hidden">Saving</span>
              </span>
            )}
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="Search (press / or Ctrl+K)"
              aria-keyshortcuts="/ Control+K Meta+K"
              title="Search items, events and screens  ( / )"
              className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2 text-sm text-slate-500 hover:bg-slate-100 sm:min-w-[11rem] sm:px-2.5 sm:py-1.5"
            >
              <Search className="h-4 w-4 shrink-0" />
              <span className="hidden sm:inline">Search…</span>
              <kbd className="ml-auto hidden rounded border border-slate-200 bg-white px-1.5 text-[11px] font-medium text-slate-400 md:inline">{isMac() ? '⌘K' : 'Ctrl K'}</kbd>
            </button>
            {canSwitch && (
              <label className="relative flex min-w-0 items-center" title="Switch site">
                <span className="sr-only">Site</span>
                <Store className="pointer-events-none absolute left-2.5 h-4 w-4 text-primary-600" />
                <select
                  value={activeSiteId}
                  onChange={(e) => {
                    switchSite(e.target.value)
                    // a record open on screen belongs to the site just left: go to its list instead
                    const section = /^\/(inventory|events)\/[^/]+/.exec(location.pathname)
                    if (section) navigate(`/${section[1]}`)
                  }}
                  className="max-w-[8.5rem] appearance-none truncate rounded-lg border border-primary-200 bg-primary-50 py-1.5 pl-8 pr-8 text-sm font-medium text-primary-800 focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-200 sm:max-w-[16rem]"
                >
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}{s.isActive ? '' : ' (deactivated)'}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-2.5 h-4 w-4 text-primary-600" />
              </label>
            )}
            {!canSwitch && user?.role === 'staff' && activeSite && (
              <span
                className="inline-flex max-w-[11rem] items-center gap-1.5 truncate rounded-lg bg-slate-100 px-2.5 py-1.5 text-sm font-medium text-slate-700 sm:max-w-[16rem]"
                title={`You work at ${activeSite.name}`}
              >
                <Store className="h-4 w-4 shrink-0 text-slate-500" /> <span className="truncate">{activeSite.name}</span>
              </span>
            )}
            {!isHome && (
              <Link
                to="/"
                className="hidden items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm text-slate-500 hover:bg-slate-100 sm:flex lg:hidden"
                title="Dashboard"
              >
                <Home className="h-4 w-4" /> Dashboard
              </Link>
            )}
          </div>
        </header>
        {user?.role === 'staff' && siteReady && !activeSite && !user?.mustChangePassword && (
          <div className="border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800 lg:px-6">
            <strong>No site assigned.</strong> Your account is not linked to a site yet, so stock cannot be shown. Ask an
            administrator to assign you to one.
          </div>
        )}
        {activeSite && !activeSite.isActive && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900 lg:px-6">
            <strong>{activeSite.name} is deactivated.</strong> Its records can be viewed but not changed.
          </div>
        )}
        {user?.defaultPassword && location.pathname !== '/profile' && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900 lg:px-6">
            <span>
              <strong>Change your password.</strong> This account still uses the default password that anyone can look up.
            </span>
            <NavLink to="/profile" className="font-medium underline">Change it now</NavLink>
          </div>
        )}
        {user?.role === 'admin' && user?.recoveryCodesRemaining === 0 && location.pathname !== '/profile' && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900 lg:px-6">
            <span>
              <strong>Create your recovery codes.</strong> If you forget your admin password, they are the only way back in.
            </span>
            <NavLink to="/profile" className="font-medium underline">Create them now</NavLink>
          </div>
        )}
        <DueAlert siteKey={siteKey} overdue={due.overdue} dueSoon={due.dueSoon} />
        <UndoBanners resetKey={`${siteKey}:${location.pathname}`} />
        <RouteEffects scroller={mainRef} focusTarget={mainRef} title={screenTitle} />
        <main id="main-content" ref={mainRef} tabIndex={-1} className="relative flex-1 overflow-y-auto p-4 pb-6 outline-none sm:p-6 lg:px-8 lg:py-7">
          {/* keyed on the site: switching site remounts the page, so every screen reloads for the new site.
              Nothing is rendered until the site is known, so no screen ever loads against a stale site. */}
          {siteReady ? (
            <Suspense fallback={<PageSkeleton variant="list" />}>
              <ErrorBoundary inline resetKey={location.pathname}>
                <div className="page-in mx-auto w-full max-w-[90rem]"><Outlet key={siteKey} /></div>
              </ErrorBoundary>
            </Suspense>
          ) : (
            <PageSkeleton variant="list" />
          )}
        </main>
        <nav
          aria-label="Quick links"
          className="quick-links flex shrink-0 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] lg:hidden"
        >
          {bottomTabs.filter((t) => canSeeRoute(t, user?.role)).map(({ to, icon: Icon, label }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                `flex min-h-[3.25rem] flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium transition-colors ${
                  isActive ? 'text-primary-700' : 'text-slate-500 active:bg-slate-100'
                }`
              }
            >
              <Icon className="h-5 w-5" aria-hidden="true" />
              {label}
            </NavLink>
          ))}
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className="flex min-h-[3.25rem] flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium text-slate-500 active:bg-slate-100"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
            More
          </button>
        </nav>
      </div>
      <CommandPalette open={searchOpen} onClose={closeSearch} />
      <Toaster />
    </div>
    </PageMetaContext.Provider>
  )
}
