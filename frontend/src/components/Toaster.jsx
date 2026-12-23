import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle, Info, Loader2, X } from 'lucide-react'
import { subscribeToasts } from '../utils/toast'

const STYLES = {
  error: 'border-red-200 bg-red-50 text-red-800',
  info: 'border-sky-200 bg-sky-50 text-sky-900',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-800',
}
const ACTION_STYLES = {
  error: 'text-red-800 hover:bg-red-100',
  info: 'text-sky-900 hover:bg-sky-100',
  success: 'text-emerald-900 hover:bg-emerald-100',
}
const BAR_STYLES = { error: 'bg-red-300', info: 'bg-sky-300', success: 'bg-emerald-300' }
const ICONS = { error: AlertTriangle, info: Info, success: CheckCircle }
const MAX_SHOWN = 4

/**
 * One notice. It closes itself after `duration` ms, but the clock stops while the pointer is over it or
 * keyboard focus is inside it (so there is always time to reach "Undo"), and restarts from the full time
 * afterwards. Notices with no duration (errors) stay until dismissed.
 */
function Note({ note, onClose }) {
  const [paused, setPaused] = useState(false)
  const [busy, setBusy] = useState(false)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (!note.duration || paused || busy) return undefined
    const t = setTimeout(() => closeRef.current(), note.duration)
    return () => clearTimeout(t)
  }, [note.duration, paused, busy])

  const Icon = ICONS[note.kind] || Info
  const runAction = async () => {
    if (busy) return
    setBusy(true)
    let keep = false
    try {
      keep = (await note.action.onClick()) === false
    } catch {
      keep = false // the action reports its own failure (usually with toast.error); this notice has done its job
    }
    if (!keep) closeRef.current()
    else setBusy(false)
  }

  return (
    <div
      role={note.kind === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setPaused(false)
      }}
      className={`toast-in pointer-events-auto relative flex w-full max-w-md items-start gap-3 overflow-hidden rounded-lg border px-4 py-3 text-sm shadow-lg ${STYLES[note.kind] || STYLES.info}`}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 break-words">{note.message}</div>
      {note.action && (
        <button
          type="button"
          onClick={runAction}
          disabled={busy}
          className={`-my-1 inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-sm font-semibold underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-current disabled:opacity-60 ${ACTION_STYLES[note.kind] || ''}`}
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          {note.action.label}
        </button>
      )}
      <button
        type="button"
        onClick={() => onClose()}
        aria-label="Dismiss"
        className="-mr-1 rounded p-0.5 opacity-60 hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-current"
      >
        <X className="h-4 w-4" />
      </button>
      {/* a thin bar shows how long is left (it freezes while paused) */}
      {note.duration > 0 && (
        <span
          aria-hidden="true"
          key={paused || busy ? 'paused' : 'running'}
          className={`toast-bar absolute inset-x-0 bottom-0 h-0.5 origin-left ${BAR_STYLES[note.kind] || ''}`}
          style={{ animationDuration: `${note.duration}ms`, animationPlayState: paused || busy ? 'paused' : 'running' }}
        />
      )}
    </div>
  )
}

/** Notices raised from anywhere in the app (see utils/toast.js). Errors stay until dismissed. */
export default function Toaster() {
  const [notes, setNotes] = useState([])

  useEffect(
    () =>
      subscribeToasts((event) => {
        if (event.type === 'dismiss') {
          setNotes((cur) => cur.filter((n) => n.id !== event.id))
          return
        }
        const { note } = event
        if (note.banner) return // shown by UndoBanners
        // a repeat of the same notice replaces the old one instead of stacking up
        setNotes((cur) => [...cur.filter((n) => n.key == null || n.key !== note.key), note].slice(-MAX_SHOWN))
      }),
    []
  )

  const dismiss = useCallback((id) => setNotes((cur) => cur.filter((n) => n.id !== id)), [])

  if (!notes.length) return null
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(3.25rem+env(safe-area-inset-bottom))] z-[90] flex flex-col items-center gap-2 p-4 sm:items-end lg:bottom-0" style={{ marginBottom: 'var(--kb, 0px)' }}>
      {notes.map((n) => (
        <Note key={n.id} note={n} onClose={() => dismiss(n.id)} />
      ))}
    </div>
  )
}
