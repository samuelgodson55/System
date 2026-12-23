import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus, Pencil, Trash2, Calendar, Eye, SearchX } from 'lucide-react'
import { useInventory } from '../context/InventoryContext'
import { useAuth } from '../context/AuthContext'
import Modal from '../components/Modal'
import StatusBadge from '../components/StatusBadge'
import EmptyState from '../components/EmptyState'
import { formatDate } from '../utils/format'
import ServerExportButtons from '../components/ServerExportButtons'
import { enterFlow } from '../hooks/useEnterFlow'
import { useConfirm } from '../components/ConfirmProvider'
import { toast } from '../utils/toast'
import { useUrlParams } from '../hooks/useUrlParams'
import SearchBar from '../components/SearchBar'
import Pagination from '../components/Pagination'
import { filterBySearch } from '../utils/usageSearch'
import DateInput from '../components/DateInput'

const emptyForm = {
  name: '',
  description: '',
  location: '',
  startDate: '',
  endDate: '',
  status: 'upcoming',
}

const statuses = ['upcoming', 'active', 'completed']

const EVENTS_PER_PAGE = 12
// search, status filter and page live in the address bar (shareable, Back button works)
const URL_DEFAULTS = { q: '', status: 'all', page: '1' }

export default function EventsPage() {
  const confirm = useConfirm()
  const { events, addEvent, updateEvent, deleteEvent } = useInventory()
  const { user } = useAuth()
  const [urlState, setUrl] = useUrlParams(URL_DEFAULTS)
  const gridTop = useRef(null)
  const isAdmin = user?.role === 'admin' // editing / deleting events is admin-only (the server enforces it too)
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [form, setForm] = useState(emptyForm)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [baseline, setBaseline] = useState('')
  useEffect(() => { if (modalOpen) setBaseline(JSON.stringify(form)) }, [modalOpen]) // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = modalOpen && JSON.stringify(form) !== baseline

  const openCreate = () => {
    setEditing(null)
    setForm(emptyForm)
    setFormError('')
    setModalOpen(true)
  }

  const openEdit = (evt) => {
    if (!isAdmin) return
    setEditing(evt)
    setForm({
      name: evt.name,
      description: evt.description || '',
      location: evt.location || '',
      // a date input only accepts YYYY-MM-DD
      startDate: String(evt.startDate || '').slice(0, 10),
      endDate: String(evt.endDate || '').slice(0, 10),
      status: evt.status,
    })
    setFormError('')
    setModalOpen(true)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (saving) return
    if (form.startDate && form.endDate && form.endDate < form.startDate) {
      setFormError('The end date cannot be before the start date')
      return
    }
    setSaving(true)
    setFormError('')
    // Editing is instant: the dialog closes and the list already shows the new values while the change is
    // sent. If the server refuses, the values are put back and the dialog reopens with what was typed.
    // (A NEW event waits for the server, which gives it its id.)
    const submitted = form
    const target = editing
    if (target) setModalOpen(false)
    try {
      if (target) {
        await updateEvent(target.id, submitted)
      } else {
        await addEvent(submitted)
        setModalOpen(false)
      }
    } catch (err) {
      setFormError(err.message || 'Could not save the event')
      if (target) {
        setEditing(target)
        setForm(submitted)
        setModalOpen(true)
      }
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (id) => {
    if (!isAdmin) return
    const target = events.find((e) => e.id === id)
    const ok = await confirm({
      title: target ? `Delete “${target.name}”?` : 'Delete this event?',
      message: 'The event is removed. Stock already issued to it stays in the history.',
      confirmLabel: 'Delete event',
      tone: 'danger',
    })
    if (!ok) return
    try {
      await deleteEvent(id)
      toast.success(target ? `Deleted “${target.name}”.` : 'Event deleted.')
    } catch (err) {
      toast.error(`Could not delete the event: ${err.message || 'the server refused it'}`)
    }
  }

  // ---- search, status filter and paging (display only; the full list stays in memory as before) ----
  const statusFilter = ['all', ...statuses].includes(urlState.status) ? urlState.status : 'all'
  const search = urlState.q
  const statusCounts = useMemo(() => {
    const c = { all: events.length }
    for (const s of statuses) c[s] = events.filter((e) => e.status === s).length
    return c
  }, [events])
  const visibleEvents = useMemo(() => {
    const byStatus = statusFilter === 'all' ? events : events.filter((e) => e.status === statusFilter)
    return filterBySearch(byStatus, search, (e) => [e.name, e.location, e.description, e.status])
  }, [events, statusFilter, search])
  const totalPages = Math.max(1, Math.ceil(visibleEvents.length / EVENTS_PER_PAGE))
  const requestedPage = Math.max(1, parseInt(urlState.page, 10) || 1)
  const page = Math.min(requestedPage, totalPages) // stays valid if the list shrinks (e.g. after a delete)
  const pagedEvents = visibleEvents.slice((page - 1) * EVENTS_PER_PAGE, page * EVENTS_PER_PAGE)
  const filtering = !!search.trim() || statusFilter !== 'all'
  const setSearch = (q) => setUrl({ q, page: 1 }, { replace: true })
  const setStatusFilter = (status) => setUrl({ status, page: 1 })
  const changePage = (p) => {
    setUrl({ page: p })
    gridTop.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="page-title">Events</h1>
          <p className="page-subtitle">
            Manage events and view stock used for each
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <ServerExportButtons dataset="events" title="Events" params={statusFilter !== 'all' ? { status: statusFilter } : {}} withRange rangeLabel="Event start date" disabled={events.length === 0} />
          <button onClick={openCreate} className="btn-primary">
            <Plus className="h-4 w-4" /> Add Event
          </button>
        </div>
      </div>

      {events.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={Calendar}
            title="No events yet"
            description="Create events to track stock used for specific occasions."
            action={
              <button onClick={openCreate} className="btn-primary">
                <Plus className="h-4 w-4" /> Add Event
              </button>
            }
          />
        </div>
      ) : (
        <>
        <div ref={gridTop} className="scroll-mt-4 space-y-3">
          <SearchBar value={search} onChange={setSearch} placeholder="Search events by name, location or description…" />
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by status">
            {['all', ...statuses].map((st) => (
              <button
                key={st}
                type="button"
                aria-pressed={statusFilter === st}
                onClick={() => setStatusFilter(st)}
                className={`rounded-full px-3 py-1 text-sm capitalize ${
                  statusFilter === st ? 'bg-primary-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
                }`}
              >
                {st} <span className={statusFilter === st ? 'text-primary-100' : 'text-slate-400'}>({statusCounts[st]})</span>
              </button>
            ))}
            {filtering && (
              <p className="ml-1 text-xs text-slate-500" aria-live="polite">
                {visibleEvents.length} of {events.length} events
              </p>
            )}
          </div>
        </div>
        {visibleEvents.length === 0 ? (
          <div className="card flex flex-col items-center gap-2 px-5 py-10 text-center text-sm text-slate-400">
            <SearchX className="h-6 w-6" />
            <p>No events match your search or filter</p>
            <button type="button" className="text-primary-600 hover:underline" onClick={() => setUrl({ q: '', status: 'all', page: 1 })}>
              Clear search and filter
            </button>
          </div>
        ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {pagedEvents.map((evt) => {
            const txnCount = evt.txnCount || 0
            return (
              <div key={evt.id} className="card flex flex-col p-5">
                <div className="mb-3 flex items-start justify-between">
                  <Calendar className="h-5 w-5 text-primary-500" />
                  <StatusBadge status={evt.status}>{evt.status}</StatusBadge>
                </div>
                <h3 className="font-semibold"><Link to={`/events/${evt.id}`} className="hover:text-primary-700 hover:underline">{evt.name}</Link></h3>
                <p className="mt-1 flex-1 text-sm text-slate-500">{evt.description}</p>
                <div className="mt-3 space-y-1 text-xs text-slate-400">
                  <p>📍 {evt.location}</p>
                  <p>
                    📅 {formatDate(evt.startDate)}
                    {evt.endDate && evt.endDate !== evt.startDate && ` → ${formatDate(evt.endDate)}`}
                  </p>
                  <p className="text-primary-600">{txnCount} stock transaction(s)</p>
                </div>
                <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                  <Link
                    to={`/events/${evt.id}`}
                    className="btn-ghost flex-1 text-xs text-primary-600"
                  >
                    <Eye className="h-3.5 w-3.5" /> View stock
                  </Link>
                  {isAdmin && (
                    <>
                      <button onClick={() => openEdit(evt)} className="btn-ghost flex-1 text-xs">
                        <Pencil className="h-3.5 w-3.5" /> Edit
                      </button>
                      <button
                        onClick={() => handleDelete(evt.id)}
                        className="btn-ghost flex-1 text-xs text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Delete
                      </button>
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </div>
        )}
        <Pagination page={page} totalPages={totalPages} onPageChange={changePage} />
        </>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        dirty={dirty}
        busy={saving}
        title={editing ? 'Edit Event' : 'Add Event'}
      >
        <form onSubmit={handleSubmit} onKeyDown={enterFlow} className="space-y-4">
          {formError && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{formError}</div>}
          <div>
            <label className="mb-1 block text-sm font-medium">Name</label>
            <input
              className="input"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">Description</label>
            <textarea
              className="input"
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">Location</label>
            <input
              className="input"
              value={form.location}
              onChange={(e) => setForm({ ...form, location: e.target.value })}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium">Start Date</label>
              <DateInput
                value={form.startDate}
                onChange={(e) => setForm({ ...form, startDate: e.target.value })}
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium">End Date</label>
              <DateInput
                value={form.endDate}
                onChange={(e) => setForm({ ...form, endDate: e.target.value })}
                required
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium">Status</label>
            <select
              className="input"
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value })}
            >
              {statuses.map((s) => (
                <option key={s} value={s}>
                  {s.charAt(0).toUpperCase() + s.slice(1)}
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setModalOpen(false)} className="btn-secondary">
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving ? 'Saving…' : editing ? 'Save' : 'Create'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
