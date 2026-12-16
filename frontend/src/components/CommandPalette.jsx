import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Calendar, CornerDownLeft, FileText, Package, Search, X } from 'lucide-react'
import { useInventory } from '../context/InventoryContext'
import { useAuth } from '../context/AuthContext'
import { ROUTES } from '../utils/navigation'
import { isLowStock } from '../utils/lowStock'
import { searchEverything } from '../utils/search'
import { baseAbbr, fmtQty } from '../utils/units'
import { formatDate } from '../utils/format'
import StatusBadge from './StatusBadge'
import { canSeeRoute } from '../utils/permissions'

/**
 * Global search / quick jump.   Open with  /  or  Ctrl+K (⌘K on a Mac)  or the search button in the header.
 * Finds items (name, SKU, category, location), events and screens. ↑ ↓ to move, Enter to open,
 * Ctrl/⌘+Enter to open in a new tab, Esc to close.
 */

const RECENT_KEY = 'inventory_recent_search'
const MAX_RECENT = 5

const readRecent = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]')
    return Array.isArray(parsed) ? parsed.filter((r) => r && (typeof r.id === 'string' || typeof r.id === 'number') && (r.type === 'item' || r.type === 'event')) : []
  } catch {
    return []
  }
}
const writeRecent = (list) => {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)))
  } catch {
    /* storage unavailable (private mode / full): recents are a convenience only */
  }
}

// Screens that can be jumped to (parameterised detail routes and /login are not destinations)
const SCREEN_KEYWORDS = {
  '/': 'home overview stats',
  '/inventory': 'items stock products list catalogue',
  '/receive': 'restock delivery incoming add stock',
  '/issue': 'give out checkout loan hand out',
  '/daily-issues': 'daily today issued',
  '/return': 'give back checkin outstanding borrowed',
  '/units': 'measure conversion pack',
  '/events': 'jobs bookings',
  '/planner': 'event planner predict forecast manpower consumables email attendance',
  '/activation': 'activation sheet event run sheet power security call time facility checklist',
  '/activity': 'log history transactions audit',
  '/faults': 'faulty broken damaged repair issues missing lost unaccounted not returned found replaced',
  '/stock-count': 'stocktake stock take physical count month end variance reconcile audit',
  '/exports': 'reports export pdf csv excel download',
  '/backups': 'backup restore',
  '/sites': 'stores locations',
  '/users': 'accounts staff people',
  '/audit-log': 'audit trail who changed what history admin changes log security',
  '/settings': 'branding company name',
  '/profile': 'account password me',
}

const isEditable = (el) => {
  if (!el || el === document.body) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

/** Registers the global shortcuts. `/` only when the person is not typing; Ctrl/⌘+K works everywhere. */
export function useCommandPaletteHotkeys(toggle, open) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.isComposing) return
      const k = e.key
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && k.toLowerCase() === 'k') {
        e.preventDefault() // browsers use Ctrl+K for their own search box
        toggle()
        return
      }
      if (k === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !open && !isEditable(e.target)) {
        e.preventDefault() // otherwise the "/" would be typed into the field that just got focus
        toggle(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggle, open])
}

export const isMac = () => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '')

export default function CommandPalette({ open, onClose }) {
  const navigate = useNavigate()
  const { user } = useAuth()
  const { items, events, units } = useInventory()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [recent, setRecent] = useState([])
  const deferred = useDeferredValue(query)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const returnFocus = useRef(null)
  const uid = useId()
  const listId = `${uid}-list`

  const screens = useMemo(
    () =>
      ROUTES.filter((r) => !r.path.includes(':') && canSeeRoute(r, user?.role)).map((r) => ({
        id: r.path,
        title: r.title,
        path: r.path,
        keywords: SCREEN_KEYWORDS[r.path] || '',
      })),
    [user?.role]
  )

  // open: remember where focus was, start clean. close: give focus back.
  useEffect(() => {
    if (!open) return undefined
    returnFocus.current = document.activeElement
    setQuery('')
    setActive(0)
    setRecent(readRecent())
    const t = setTimeout(() => inputRef.current?.focus(), 0)
    return () => {
      clearTimeout(t)
      const back = returnFocus.current
      if (back && typeof back.focus === 'function' && document.contains(back)) back.focus()
    }
  }, [open])

  // Flat, ordered list of what can be chosen (drives arrow keys), plus the same data grouped for display
  const groups = useMemo(() => {
    const q = deferred.trim()
    if (!q) {
      const byId = (list) => new Map(list.map((r) => [r.id, r]))
      const itemMap = byId(items)
      const eventMap = byId(events)
      const recents = recent
        .map((r) => (r.type === 'item' ? { kind: 'item', record: itemMap.get(r.id) } : { kind: 'event', record: eventMap.get(r.id) }))
        .filter((r) => r.record)
      return [
        recents.length && { label: 'Recent', rows: recents },
        { label: 'Go to', rows: screens.map((s) => ({ kind: 'screen', record: s })) },
      ].filter(Boolean)
    }
    const found = searchEverything({ query: q, items, events, screens, limit: 8 })
    return [
      found.items.length && { label: 'Items', rows: found.items.map((record) => ({ kind: 'item', record })) },
      found.events.length && { label: 'Events', rows: found.events.map((record) => ({ kind: 'event', record })) },
      found.screens.length && { label: 'Screens', rows: found.screens.map((record) => ({ kind: 'screen', record })) },
    ].filter(Boolean)
  }, [deferred, items, events, screens, recent])

  const flat = useMemo(() => groups.flatMap((g) => g.rows), [groups])

  // a new result set starts at its best match
  useEffect(() => setActive(0), [deferred])
  useEffect(() => {
    if (active > flat.length - 1) setActive(Math.max(0, flat.length - 1))
  }, [flat.length, active])

  useEffect(() => {
    if (!open) return
    document.getElementById(`${uid}-opt-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open, uid])

  const hrefOf = (row) =>
    row.kind === 'item' ? `/inventory/${row.record.id}` : row.kind === 'event' ? `/events/${row.record.id}` : row.record.path

  const choose = useCallback(
    (row, newTab = false) => {
      if (!row) return
      const href = hrefOf(row)
      if (newTab) {
        window.open(href, '_blank', 'noopener')
        return
      }
      if (row.kind !== 'screen') {
        writeRecent([{ type: row.kind, id: row.record.id }, ...readRecent().filter((r) => !(r.type === row.kind && r.id === row.record.id))])
      }
      returnFocus.current = null // the new screen takes focus (RouteEffects); do not pull it back to the old page
      onClose()
      navigate(href)
    },
    [navigate, onClose]
  )

  const onKeyDown = (e) => {
    if (e.nativeEvent.isComposing) return
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        if (flat.length) setActive((a) => (a + 1) % flat.length)
        break
      case 'ArrowUp':
        e.preventDefault()
        if (flat.length) setActive((a) => (a - 1 + flat.length) % flat.length)
        break
      case 'Home':
        if (e.ctrlKey || e.metaKey) { e.preventDefault(); setActive(0) }
        break
      case 'End':
        if (e.ctrlKey || e.metaKey) { e.preventDefault(); setActive(Math.max(0, flat.length - 1)) }
        break
      case 'Enter':
        e.preventDefault()
        choose(flat[active], e.ctrlKey || e.metaKey)
        break
      case 'Escape':
        e.preventDefault()
        e.stopPropagation()
        if (query) setQuery('')
        else onClose()
        break
      case 'Tab':
        e.preventDefault() // keep focus in the dialog: the input is the only stop
        break
      default:
    }
  }

  if (!open) return null

  let index = -1
  const mac = isMac()

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center px-4 pt-[10vh] sm:pt-[14vh]" onKeyDown={onKeyDown}>
      <div className="absolute inset-0 bg-slate-900/50" onMouseDown={onClose} aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        className="relative flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl ring-1 ring-slate-200"
      >
        <div className="flex items-center gap-2 border-b border-slate-200 px-4">
          <Search className="h-5 w-5 shrink-0 text-slate-400" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={flat.length ? `${uid}-opt-${active}` : undefined}
            aria-autocomplete="list"
            aria-label="Search items, events and screens"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search items, events, screens…"
            className="h-12 min-w-0 flex-1 border-0 bg-transparent text-base text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-0"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close search"
            className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 sm:hidden"
          >
            <X className="h-5 w-5" />
          </button>
          <kbd className="hidden rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-500 sm:inline">Esc</kbd>
        </div>

        <div ref={listRef} id={listId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
          {groups.map((group) => (
            <div key={group.label} role="group" aria-label={group.label}>
              <p className="px-4 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{group.label}</p>
              {group.rows.map((row) => {
                index += 1
                const i = index
                const isActive = i === active
                return (
                  <a
                    key={`${row.kind}-${row.record.id}`}
                    id={`${uid}-opt-${i}`}
                    role="option"
                    aria-selected={isActive}
                    href={hrefOf(row)}
                    tabIndex={-1}
                    onMouseMove={() => !isActive && setActive(i)}
                    onClick={(e) => {
                      // plain click: navigate inside the app; modified clicks keep the browser's new-tab behaviour
                      if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return
                      e.preventDefault()
                      choose(row)
                    }}
                    className={`flex items-center gap-3 px-4 py-2.5 text-left no-underline ${isActive ? 'bg-primary-50' : ''}`}
                  >
                    <ResultRow row={row} units={units} />
                    {isActive && <CornerDownLeft className="hidden h-4 w-4 shrink-0 text-primary-500 sm:block" aria-hidden="true" />}
                  </a>
                )
              })}
            </div>
          ))}
          {query.trim() && flat.length === 0 && (
            <p className="px-4 py-10 text-center text-sm text-slate-500" role="status">
              Nothing found for “{query.trim()}”.
              <span className="mt-1 block text-xs text-slate-400">Try a name, a SKU or part of a location.</span>
            </p>
          )}
        </div>

        <div className="hidden items-center gap-4 border-t border-slate-100 bg-slate-50 px-4 py-2 text-[11px] text-slate-500 sm:flex">
          <span><kbd className="font-sans font-semibold">↑↓</kbd> move</span>
          <span><kbd className="font-sans font-semibold">Enter</kbd> open</span>
          <span><kbd className="font-sans font-semibold">{mac ? '⌘' : 'Ctrl'}+Enter</kbd> new tab</span>
          <span className="ml-auto"><kbd className="font-sans font-semibold">/</kbd> or <kbd className="font-sans font-semibold">{mac ? '⌘K' : 'Ctrl+K'}</kbd> to search anywhere</span>
        </div>
      </div>
    </div>
  )
}

function ResultRow({ row, units }) {
  const r = row.record
  if (row.kind === 'item') {
    const isKit = r.itemType === 'kit'
    const low = isLowStock(r)
    return (
      <>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500"><Package className="h-4 w-4" /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-slate-900">{r.name}</span>
          <span className="block truncate text-xs text-slate-500">{[r.sku, r.category, r.location].filter(Boolean).join(' · ')}</span>
        </span>
        <span className={`shrink-0 text-sm tabular-nums ${low ? 'text-red-600' : 'text-slate-500'}`}>
          {fmtQty(r.quantity)} {isKit ? 'sets' : baseAbbr(r, units)}
        </span>
      </>
    )
  }
  if (row.kind === 'event') {
    return (
      <>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500"><Calendar className="h-4 w-4" /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-slate-900">{r.name}</span>
          <span className="block truncate text-xs text-slate-500">
            {[r.location, r.startDate && formatDate(r.startDate)].filter(Boolean).join(' · ')}
          </span>
        </span>
        {r.status && <StatusBadge status={r.status}>{r.status}</StatusBadge>}
      </>
    )
  }
  return (
    <>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500"><FileText className="h-4 w-4" /></span>
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-900">{r.title}</span>
    </>
  )
}
