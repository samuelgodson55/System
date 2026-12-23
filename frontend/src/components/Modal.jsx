import { X } from 'lucide-react'
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useCloseGuard } from '../hooks/useCloseGuard'
import { useUnsavedChanges } from '../hooks/useUnsavedChanges'
import UndoBanners from './UndoBanners'

const ModalDirtyContext = createContext(null)

// Page scroll is locked while ANY dialog is open. A counter keeps it locked when one dialog closes
// under another (a confirm over an edit form), instead of unlocking as soon as the first one closes.
let openDialogs = 0
function lockScroll() {
  if (openDialogs++ === 0) document.body.style.overflow = 'hidden'
}
function unlockScroll() {
  if (--openDialogs <= 0) {
    openDialogs = 0
    document.body.style.overflow = ''
  }
}

/**
 * For a form that lives INSIDE a <Modal>: report whether it holds unsaved input, and the dialog will ask
 * before it closes (Esc / X / click outside). Does nothing outside a dialog.
 */
export function useModalDirty(dirty) {
  const ctx = useContext(ModalDirtyContext)
  const setDirty = ctx?.setDirty
  useEffect(() => {
    if (!setDirty) return undefined
    setDirty(!!dirty)
    return () => setDirty(false)
  }, [setDirty, dirty])
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * A dialog. Escape, the X and a click outside all call onClose.
 *
 *   dirty   true while the dialog holds input that has not been saved: closing it any of those ways first asks
 *           "Discard changes?", and leaving the page / closing the tab is warned about too.
 *   busy    true while a save is running: closing is ignored so the dialog cannot vanish under a request.
 *
 * Keyboard / assistive technology: role=dialog + aria-modal, labelled by its title, focus moves in when it
 * opens, Tab stays inside, and focus goes back to what opened it when it closes.
 */
export default function Modal({ open, onClose, title, children, size = 'md', dirty: dirtyProp = false, busy = false }) {
  const titleId = useId()
  const panelRef = useRef(null)
  const [innerDirty, setInnerDirty] = useState(false) // reported by a form inside (useModalDirty)
  const dirty = dirtyProp || innerDirty
  useUnsavedChanges(open && dirty)

  useEffect(() => {
    if (!open) return undefined
    lockScroll()
    return unlockScroll
  }, [open])

  const requestClose = useCloseGuard(dirty, onClose, busy)
  const ctxValue = useMemo(() => ({ setDirty: setInnerDirty, requestClose }), [requestClose])

  // focus in on open (unless a field inside already took it, e.g. autoFocus), and back to the opener on close
  useEffect(() => {
    if (!open) return undefined
    const opener = document.activeElement
    const panel = panelRef.current
    if (panel && !panel.contains(document.activeElement)) {
      const first = panel.querySelector('input:not([type="hidden"]):not([disabled]), textarea, select')
      ;(first || panel).focus({ preventScroll: true })
    }
    return () => {
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus({ preventScroll: true })
    }
  }, [open])

  const onKeyDown = (e) => {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.stopPropagation()
      requestClose()
    } else if (e.key === 'Tab' && panelRef.current) {
      const nodes = [...panelRef.current.querySelectorAll(FOCUSABLE)].filter((n) => n.offsetParent !== null || n === document.activeElement)
      if (!nodes.length) return
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  if (!open) return null

  const sizes = {
    sm: 'max-w-md',
    md: 'max-w-lg',
    lg: 'max-w-2xl',
    xl: 'max-w-4xl',
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" style={{ bottom: 'var(--kb, 0px)' }} onKeyDown={onKeyDown}>
      <div className="absolute inset-0 bg-slate-900/50 backdrop-blur-[1px]" onClick={requestClose} aria-hidden="true" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={{ maxHeight: 'min(92dvh, 100%)' }} /* never taller than what the keyboard leaves visible */
        className={`relative w-full ${sizes[size]} max-h-[92vh] max-h-[92dvh] overflow-y-auto overscroll-contain rounded-t-2xl bg-white shadow-2xl ring-1 ring-slate-900/5 outline-none sm:rounded-2xl`}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between rounded-t-2xl border-b border-slate-100 bg-white px-5 py-3.5">
          <h2 id={titleId} className="text-base font-semibold text-slate-900">{title}</h2>
          <button
            type="button"
            onClick={requestClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {/* an "Undo" raised while this dialog stays open would otherwise sit behind it */}
        <UndoBanners />
        <ModalDirtyContext.Provider value={ctxValue}>
          <div className="p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:p-5">{children}</div>
        </ModalDirtyContext.Provider>
      </div>
    </div>
  )
}
