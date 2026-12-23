import { useEffect, useState } from 'react'
import { Loader2, Undo2, X } from 'lucide-react'
import { subscribeToasts, toast } from '../utils/toast'

const MAX_SHOWN = 3

/**
 * "Undo" offers, as banners between the header and the page. They do not scroll away or vanish after a few seconds:
 * each stays until it is used or closed, the person leaves the screen or switches site (`resetKey`), or the time the
 * server accepts an Undo runs out. Open dialogs show their own copy (Modal.jsx), so a dialog never hides the offer. Anything raises one with toast.success(..., { action: { label: 'Undo', ... } }).
 */
export default function UndoBanners({ resetKey, className = '' }) {
  const [notes, setNotes] = useState([])

  useEffect(
    () =>
      subscribeToasts((event) => {
        if (event.type === 'dismiss') {
          setNotes((cur) => cur.filter((n) => n.id !== event.id))
          return
        }
        const { note } = event
        if (note.banner) setNotes((cur) => [note, ...cur.filter((n) => n.key == null || n.key !== note.key)].slice(0, MAX_SHOWN))
      }),
    []
  )
  useEffect(() => { setNotes([]) }, [resetKey])

  if (!notes.length) return null
  return (
    <div className={`max-h-[35vh] shrink-0 space-y-2 overflow-y-auto border-b border-slate-200 bg-white px-4 py-2 lg:px-6 ${className}`} data-testid="undo-banners">
      {notes.map((n) => (
        <Banner key={n.id} note={n} onClose={() => toast.dismiss(n.id)} />
      ))}
    </div>
  )
}

function Banner({ note, onClose }) {
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const t = setTimeout(onClose, note.duration)
    return () => clearTimeout(t)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- the time runs from when the banner appeared

  const undo = async () => {
    setBusy(true)
    let keep = false
    try {
      keep = (await note.action.onClick()) === false
    } catch {
      keep = false // the action reports its own failure with toast.error
    }
    if (keep) setBusy(false)
    else onClose()
  }

  return (
    <div role="status" className={`${note.kind === 'info' ? 'notice-info' : 'notice-success'} items-center`}>
      <div className="min-w-0 flex-1 break-words">{note.message}</div>
      <button type="button" className="btn-secondary btn-sm shrink-0" disabled={busy} onClick={undo}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Undo2 className="h-4 w-4" aria-hidden="true" />}
        {busy ? 'Undoing…' : 'Undo'}
      </button>
      <button type="button" aria-label="Dismiss" className="shrink-0 rounded p-1 opacity-60 hover:opacity-100" onClick={onClose}>
        <X className="h-4 w-4" />
      </button>
    </div>
  )
}
