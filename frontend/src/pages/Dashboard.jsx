import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Package,
  Boxes,
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Calendar,
  TrendingDown,
  Wrench,
} from 'lucide-react'
import { useInventory } from '../context/InventoryContext'
import { api } from '../utils/api'
import StatusBadge from '../components/StatusBadge'
import ActivityRow from '../components/ActivityRow'
import Pagination from '../components/Pagination'
import { baseAbbr, fmtQty } from '../utils/units'
import ServerExportButtons from '../components/ServerExportButtons'
import { useFaultSummary } from '../utils/faults'
import { usePermissions } from '../hooks/usePermissions'
import { useSite } from '../context/SiteContext'
import { Skeleton } from '../components/Skeleton'
import SitesOverview from '../components/SitesOverview'
import RequestAlerts from '../components/requests/RequestAlerts'
import { dashboardEvents, eventStockPath, stockStamp } from '../utils/eventLinks'

// rows visible per section on the dashboard
const PAGE_SIZE = 5

export default function Dashboard() {
  const { items, events, units, getUnit } = useInventory()
  const faults = useFaultSummary()
  const { canOperateStock, canSwitchSites } = usePermissions()
  const { activeSite, isMultiSite } = useSite()
  // Numbers come from the server, so the dashboard stays fast however long the ledger gets.
  // Low stock and recent activity are paged on the server too: only PAGE_SIZE rows are fetched at a time.
  const [stats, setStats] = useState(null)
  const [low, setLow] = useState({ rows: [], total: 0, page: 1 })
  const [activity, setActivity] = useState({ rows: [], total: 0, page: 1 })
  const [lowPage, setLowPage] = useState(1)
  const [activityPage, setActivityPage] = useState(1)
  const [lowLoading, setLowLoading] = useState(true)
  const [activityLoading, setActivityLoading] = useState(true)
  // Re-read the dashboard numbers whenever stock or a reorder level changes (computed once per list, not on every render)
  const itemsStamp = useMemo(() => stockStamp(items), [items])
  const itemsById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])

  useEffect(() => {
    let live = true
    api
      .getStats()
      .then((st) => live && setStats(st))
      .catch(console.error)
    return () => {
      live = false
    }
  }, [itemsStamp])

  useEffect(() => {
    let live = true
    setLowLoading(true)
    api
      .getItems({ lowStock: 1, page: lowPage, limit: PAGE_SIZE })
      .then((res) => {
        if (!live) return
        const total = res.total || 0
        const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
        // restocking can leave fewer pages than we are on: step back instead of showing an empty page
        if (lowPage > pages) return setLowPage(pages)
        setLow({ rows: res.items || [], total, page: lowPage })
      })
      .catch(console.error)
      .finally(() => live && setLowLoading(false))
    return () => {
      live = false
    }
  }, [itemsStamp, lowPage])

  useEffect(() => {
    let live = true
    setActivityLoading(true)
    api
      .getTransactions({
        topLevel: 1,
        withTotal: 1,
        limit: PAGE_SIZE,
        offset: (activityPage - 1) * PAGE_SIZE,
      })
      .then((res) => {
        if (!live) return
        const total = res.total || 0
        const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
        if (activityPage > pages) return setActivityPage(pages)
        setActivity({ rows: res.transactions || [], total, page: activityPage })
      })
      .catch(console.error)
      .finally(() => live && setActivityLoading(false))
    return () => {
      live = false
    }
  }, [itemsStamp, activityPage])

  const lowPages = Math.max(1, Math.ceil(low.total / PAGE_SIZE))
  const activityPages = Math.max(1, Math.ceil(activity.total / PAGE_SIZE))

  const activeEvents = useMemo(() => dashboardEvents(events), [events])

  const stats4 = [
    { label: 'Items', hint: 'Different products tracked', value: stats?.totalItems ?? items.length, icon: Package, tone: 'bg-sky-50 text-sky-600', to: '/inventory' },
    { label: 'Units in stock', hint: 'Across all items', value: (stats?.totalStock ?? 0).toLocaleString(), icon: Boxes, tone: 'bg-primary-50 text-primary-600', to: '/inventory' },
    { label: 'Low stock', hint: 'At or below reorder level', value: stats?.lowStockCount ?? low.total, icon: AlertTriangle, tone: 'bg-amber-50 text-amber-600', to: '/inventory?lowStock=1' },
    { label: 'Transactions', hint: 'All receipts, issues and returns', value: stats?.transactionCount ?? 0, icon: TrendingDown, tone: 'bg-emerald-50 text-emerald-600', to: '/activity' },
  ]

  return (
    <div className="space-y-6">
      <div className="page-header">
        <div>
          <h1 className="page-title">Dashboard</h1>
          <p className="page-subtitle">
            Overview of {isMultiSite && activeSite ? <strong className="font-semibold text-slate-700">{activeSite.name}</strong> : 'your inventory'}
          </p>
        </div>
        {canOperateStock && (
          <div className="page-actions">
            <Link to="/receive" className="btn-primary">
              <ArrowDownToLine className="h-4 w-4" /> Receive stock
            </Link>
            <Link to="/issue" className="btn-secondary">
              <ArrowUpFromLine className="h-4 w-4" /> Issue stock
            </Link>
          </div>
        )}
      </div>

      <RequestAlerts stamp={itemsStamp} />

      {/* Stats */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {stats4.map((s) => (
          <Link key={s.label} to={s.to} className="card group flex items-start gap-3 p-4 sm:items-center transition hover:border-slate-300 hover:shadow sm:gap-4 sm:p-5">
            <div className={`hidden h-11 w-11 shrink-0 items-center justify-center rounded-lg sm:flex ${s.tone}`}>
              <s.icon className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              {stats ? <p className="text-2xl font-semibold tabular-nums text-slate-900">{s.value}</p> : <Skeleton className="my-1 h-7 w-16" />}
              <p className="text-sm font-medium text-slate-700">{s.label}</p>
              <p className="text-xs leading-snug text-slate-400">{s.hint}</p>
            </div>
          </Link>
        ))}
      </div>

      {canSwitchSites && isMultiSite && <SitesOverview />}

      {faults.open > 0 && (
        <Link to="/faults" className={`card grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 p-4 hover:shadow-md sm:grid-cols-[auto_minmax(0,1fr)_auto] ${faults.missing > 0 ? 'border-rose-200 bg-rose-50' : 'border-amber-200 bg-amber-50'}`}>
          <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${faults.missing > 0 ? 'bg-rose-500' : 'bg-amber-500'}`}>
            <Wrench className="h-5 w-5 text-white" />
          </div>
          <div className="min-w-0">
            <p className={`font-semibold ${faults.missing > 0 ? 'text-rose-900' : 'text-amber-900'}`}>
              {faults.open} open {faults.open === 1 ? 'record' : 'records'} across {faults.itemsAffected} {faults.itemsAffected === 1 ? 'item' : 'items'}
            </p>
            <p className={`text-sm ${faults.missing > 0 ? 'text-rose-800' : 'text-amber-800'}`}>
              {/* each count wraps as a whole, never between the number and its words */}
              <span className="flex flex-wrap gap-x-3">
                {[[faults.unusable, 'out of service'], [faults.usable, 'usable with fault'], [faults.missing || 0, 'missing'], [faults.unaccounted || 0, 'unaccounted']].map(([n, label]) => (
                  <span key={label} className="whitespace-nowrap">{n} {label}</span>
                ))}
              </span>
            </p>
          </div>
          <span className={`col-start-2 text-sm font-medium underline sm:col-start-3 ${faults.missing > 0 ? 'text-rose-900' : 'text-amber-900'}`}>View faults &amp; missing items</span>
        </Link>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Low stock */}
        <div className="card flex flex-col">
          <div className="card-header">
            <h2 className="card-title">Low Stock Alerts</h2>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <ServerExportButtons compact dataset="low-stock" title="Low stock / reorder list" disabled={low.total === 0} />
              <Link to="/inventory?lowStock=1" className="card-link">
                View all
              </Link>
            </div>
          </div>
          <div className={`divide-y divide-slate-100 ${lowLoading ? 'opacity-60' : ''}`}>
            {low.rows.length === 0 ? (
              <p className="px-5 py-10 text-center text-sm text-slate-400">
                {lowLoading ? 'Loading…' : 'All items are above reorder level'}
              </p>
            ) : (
              low.rows.map((item) => (
                <Link
                  key={item.id}
                  to={`/inventory/${item.id}`}
                  className="flex items-center justify-between px-5 py-3 hover:bg-slate-50"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{item.name}</p>
                    <p className="text-xs text-slate-400">{item.sku}</p>
                  </div>
                  <div className="shrink-0 whitespace-nowrap text-right">
                    <p className="text-sm font-semibold text-red-600">{fmtQty(item.quantity)} {item.itemType === 'kit' ? 'sets' : baseAbbr(item, units)}</p>
                    <p className="text-xs text-slate-400">Reorder at {item.reorderLevel}</p>
                  </div>
                </Link>
              ))
            )}
          </div>
          {lowPages > 1 && (
            <div className="mt-auto px-5 pb-4">
              <Pagination page={lowPage} totalPages={lowPages} onPageChange={setLowPage} />
            </div>
          )}
        </div>

        {/* Recent transactions */}
        <div className="card flex flex-col">
          <div className="card-header">
            <h2 className="card-title">Recent Activity</h2>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <ServerExportButtons compact dataset="transactions" title="Transaction ledger" withRange />
              <Link to="/activity" className="card-link">
                View all
              </Link>
            </div>
          </div>
          <div className={`divide-y divide-slate-100 ${activityLoading ? 'opacity-60' : ''}`}>
            {activity.rows.length === 0 ? (
              <p className="px-5 py-10 text-center text-sm text-slate-400">
                {activityLoading ? 'Loading…' : 'No activity yet'}
              </p>
            ) : (
              activity.rows.map((txn) => (
                <ActivityRow
                  key={txn.id}
                  txn={txn}
                  item={itemsById.get(txn.itemId)}
                  unit={getUnit(txn.unitId)}
                />
              ))
            )}
          </div>
          {activityPages > 1 && (
            <div className="mt-auto px-5 pb-4">
              <Pagination page={activityPage} totalPages={activityPages} onPageChange={setActivityPage} />
            </div>
          )}
        </div>
      </div>

      {/* Active events */}
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">Upcoming & Active Events</h2>
          <Link to="/events" className="card-link">
            Manage events
          </Link>
        </div>
        <div className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-3">
          {activeEvents.length === 0 ? (
            <p className="col-span-full py-4 text-center text-sm text-slate-400">No upcoming or active events</p>
          ) : (
            activeEvents.map((evt) => (
              <Link
                key={evt.id}
                to={eventStockPath(evt.id)}
                className="group block rounded-lg border border-slate-200 p-4 transition hover:border-primary-300 hover:bg-slate-50 hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
              >
                <div className="mb-2 flex items-start justify-between">
                  <Calendar className="h-5 w-5 text-primary-500" aria-hidden="true" />
                  <StatusBadge status={evt.status}>{evt.status}</StatusBadge>
                </div>
                <p className="font-medium group-hover:text-primary-700">{evt.name}</p>
                {evt.location && <p className="mt-1 text-xs text-slate-500">{evt.location}</p>}
                <p className="mt-1 text-xs text-slate-400">
                  {evt.startDate}
                  {evt.endDate && evt.endDate !== evt.startDate ? ` → ${evt.endDate}` : ''}
                </p>
                <p className="mt-2 text-xs font-medium text-primary-600 group-hover:underline">View stock used →</p>
              </Link>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
