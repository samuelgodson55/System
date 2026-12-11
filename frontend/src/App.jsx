import { lazy } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { useAuth } from './context/AuthContext'
import Layout from './components/Layout'
import Login from './pages/Login'
import Dashboard from './pages/Dashboard'
import Redirect from './components/Redirect'
import { NotFound, AccessDenied } from './components/StatusPage'
import { AppShellSkeleton } from './components/Skeleton'
import { LEGACY_REDIRECTS, loginUrl, pathOf, safeInternalPath } from './utils/navigation'
import { isAdmin, canOperateStock } from './utils/permissions'

// Pages load on demand, so the first screen downloads far less code
const InventoryList = lazy(() => import('./pages/InventoryList'))
const ItemDetail = lazy(() => import('./pages/ItemDetail'))
const ReceiveStock = lazy(() => import('./pages/ReceiveStock'))
const IssueStock = lazy(() => import('./pages/IssueStock'))
const DailyIssues = lazy(() => import('./pages/DailyIssues'))
const ReturnStock = lazy(() => import('./pages/ReturnStock'))
const UnitsPage = lazy(() => import('./pages/UnitsPage'))
const EventsPage = lazy(() => import('./pages/EventsPage'))
const EventDetail = lazy(() => import('./pages/EventDetail'))
const EventPlanner = lazy(() => import('./pages/EventPlanner'))
const ActivationSheets = lazy(() => import('./pages/ActivationSheets'))
const AuditLogPage = lazy(() => import('./pages/AuditLogPage'))
const BackupPage = lazy(() => import('./pages/BackupPage'))
const ProfilePage = lazy(() => import('./pages/ProfilePage'))
const SettingsPage = lazy(() => import('./pages/SettingsPage'))
const ExportsPage = lazy(() => import('./pages/ExportsPage'))
const DepartmentHistory = lazy(() => import('./pages/DepartmentHistory'))
const FaultsPage = lazy(() => import('./pages/FaultsPage'))
const ReplacedParts = lazy(() => import('./pages/ReplacedParts'))
const StockCountsPage = lazy(() => import('./pages/StockCountsPage'))
const StockCountDetail = lazy(() => import('./pages/StockCountDetail'))
const ActivityPage = lazy(() => import('./pages/ActivityPage'))
const UsersPage = lazy(() => import('./pages/UsersPage'))
const SitesPage = lazy(() => import('./pages/SitesPage'))

/**
 * Signed-out visitors are sent to the login page WITH the address they asked for (?next=), so a
 * bookmarked or shared link such as /inventory/123 or /faults?status=resolved opens exactly that
 * screen right after signing in. Sessions that ended on their own say so (reason=expired).
 */
function ProtectedRoute({ children }) {
  const { user, loading, sessionEnded } = useAuth()
  const location = useLocation()
  if (loading) return <AppShellSkeleton />
  if (!user) {
    // a deliberate sign-out must not bounce the person back to the page they just left
    if (location.state?.signedOut) return <Navigate to="/login" replace state={{ signedOut: true }} />
    return <Navigate to={loginUrl(pathOf(location), sessionEnded ? 'expired' : undefined)} replace />
  }
  // An admin-issued temporary password has to be replaced before anything else (the server enforces this too).
  // The original destination travels along so the person lands there afterwards.
  if (user.mustChangePassword && location.pathname !== '/profile') {
    const next = safeInternalPath(pathOf(location), '/')
    return <Navigate to={next === '/' ? '/profile' : `/profile?next=${encodeURIComponent(next)}`} replace />
  }
  return children
}

/** Administrator-only screens: staff and managers see a clear explanation rather than a blank page or a silent redirect. */
function RequireAdmin({ children }) {
  const { user } = useAuth()
  return isAdmin(user?.role) ? children : <AccessDenied />
}

/** Units and Event Planner: not for managers (the menu hides them too). */
function RequireNotManager({ children }) {
  const { user } = useAuth()
  return user?.role === 'manager' ? <AccessDenied /> : children
}

/** Issue / receive / return: staff and admins only. Managers are view and approve only. */
function RequireStockOperator({ children }) {
  const { user } = useAuth()
  return canOperateStock(user?.role) ? children : <AccessDenied />
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <Layout />
          </ProtectedRoute>
        }
      >
        <Route index element={<Dashboard />} />
        <Route path="inventory" element={<InventoryList />} />
        <Route path="inventory/:id" element={<ItemDetail />} />
        <Route path="receive" element={<RequireStockOperator><ReceiveStock /></RequireStockOperator>} />
        <Route path="issue" element={<RequireStockOperator><IssueStock /></RequireStockOperator>} />
        <Route path="daily-issues" element={<DailyIssues />} />
        <Route path="return" element={<RequireStockOperator><ReturnStock /></RequireStockOperator>} />
        <Route path="units" element={<RequireNotManager><UnitsPage /></RequireNotManager>} />
        <Route path="events" element={<EventsPage />} />
        <Route path="events/:id" element={<EventDetail />} />
        <Route path="planner" element={<RequireNotManager><EventPlanner /></RequireNotManager>} />
        <Route path="activation" element={<RequireNotManager><ActivationSheets /></RequireNotManager>} />
        <Route path="activity" element={<ActivityPage />} />
        <Route path="faults" element={<FaultsPage />} />
        <Route path="recovered-parts" element={<ReplacedParts />} />
        <Route path="stock-count" element={<StockCountsPage />} />
        <Route path="stock-count/:id" element={<StockCountDetail />} />
        <Route path="exports" element={<ExportsPage />} />
        <Route path="department-history" element={<DepartmentHistory />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="backups" element={<RequireAdmin><BackupPage /></RequireAdmin>} />
        <Route path="settings" element={<RequireAdmin><SettingsPage /></RequireAdmin>} />
        <Route path="sites" element={<RequireAdmin><SitesPage /></RequireAdmin>} />
        <Route path="users" element={<RequireAdmin><UsersPage /></RequireAdmin>} />
        <Route path="audit-log" element={<RequireAdmin><AuditLogPage /></RequireAdmin>} />

        {/* old / guessable addresses -> the real screen (query string and #hash are kept) */}
        {LEGACY_REDIRECTS.filter(([from]) => from !== '/').map(([from, to]) => (
          <Route key={from} path={from.slice(1)} element={<Redirect to={to} />} />
        ))}

        {/* anything else: a helpful 404 inside the app shell (the menu stays usable) */}
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}
