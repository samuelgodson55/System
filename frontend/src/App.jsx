import { lazy } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { useAuth } from './context/AuthContext'
import Layout from './components/Layout'
import Login from './pages/Login'
import Dashboard from './pages/Dashboard'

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
const BackupPage = lazy(() => import('./pages/BackupPage'))
const ProfilePage = lazy(() => import('./pages/ProfilePage'))
const SettingsPage = lazy(() => import('./pages/SettingsPage'))
const ExportsPage = lazy(() => import('./pages/ExportsPage'))
const FaultsPage = lazy(() => import('./pages/FaultsPage'))
const ActivityPage = lazy(() => import('./pages/ActivityPage'))
const UsersPage = lazy(() => import('./pages/UsersPage'))
const SitesPage = lazy(() => import('./pages/SitesPage'))

function ProtectedRoute({ children }) {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary-500 border-t-transparent" />
      </div>
    )
  }
  if (!user) return <Navigate to="/login" replace />
  // An admin-issued temporary password has to be replaced before anything else (the server enforces this too)
  if (user.mustChangePassword && location.pathname !== '/profile') return <Navigate to="/profile" replace />
  return children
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
        <Route path="receive" element={<ReceiveStock />} />
        <Route path="issue" element={<IssueStock />} />
        <Route path="daily-issues" element={<DailyIssues />} />
        <Route path="return" element={<ReturnStock />} />
        <Route path="units" element={<UnitsPage />} />
        <Route path="events" element={<EventsPage />} />
        <Route path="events/:id" element={<EventDetail />} />
        <Route path="activity" element={<ActivityPage />} />
        <Route path="faults" element={<FaultsPage />} />
        <Route path="exports" element={<ExportsPage />} />
        <Route path="backups" element={<BackupPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="sites" element={<SitesPage />} />
        <Route path="users" element={<UsersPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
