import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle } from 'lucide-react'

/**
 * An in-page replacement for window.confirm(): same one-line use, but styled, keyboard friendly and
 * able to say what the button will actually do ("Delete item", "Discard changes") instead of "OK".
 *
 *   const confirm = useConfirm()
 *   if (!(await confirm({ title: 'Delete this event?', message: '…', confirmLabel: 'Delete', tone: 'danger' }))) return
 *
 * Resolves true on the confirm button and false on Cancel, Escape or a click outside.
 * Only one question is open at a time; a second call while one is open gets false straight away.
 */
const ConfirmContext = createContext(null)

export function ConfirmProvider({ children }) {
  const [ask, setAsk] = useState(null) // { options, resolve }
  const askRef = useRef(null)
  askRef.current = ask

  const confirm = useCallback(
    (options) =>
      new Promise((resolve) => {
        if (askRef.current) return resolve(false)
        setAsk({ options: typeof options === 'string' ? { message: options } : options || {}, resolve })
      }),
    []
  )

  const settle = useCallback((answer) => {
    askRef.current?.resolve(answer)
    setAsk(null)
  }, [])

  const value = useMemo(() => confirm, [confirm])
  return (
    <ConfirmContext.Provider value={value}>
      {children}
      {ask && <ConfirmDialog {...ask.options} onAnswer={settle} />}
    </ConfirmContext.Provider>
  )
}

export function useConfirm() {
  const fn = useContext(ConfirmContext)
  if (!fn) throw new Error('useConfirm must be used within ConfirmProvider')
  return fn
}

function ConfirmDialog({
  title = 'Are you sure?',
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'default', // 'danger' | 'default'
  onAnswer,
}) {
  const cancelRef = useRef(null)
  const confirmRef = useRef(null)
  const returnTo = useRef(typeof document !== 'undefined' ? document.activeElement : null)
  const danger = tone === 'danger'

  useEffect(() => {
    // a destructive question starts on the safe button, so a stray Enter cannot delete anything
    ;(danger ? cancelRef : confirmRef).current?.focus()
    const previous = returnTo.current
    return () => {
      if (previous && typeof previous.focus === 'function' && document.contains(previous)) previous.focus()
    }
  }, [danger])

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onAnswer(false)
    } else if (e.key === 'Tab') {
      // keep focus inside the dialog
      const first = cancelRef.current
      const last = confirmRef.current
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" style={{ bottom: 'var(--kb, 0px)' }} onKeyDown={onKeyDown}>
      <div className="absolute inset-0 bg-black/40" onClick={() => onAnswer(false)} />
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby={message ? 'confirm-message' : undefined}
        className="relative w-full max-w-md rounded-xl bg-white p-5 shadow-xl"
      >
        <div className="flex items-start gap-3">
          {danger && (
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-red-100 text-red-600">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </span>
          )}
          <div className="min-w-0">
            <h2 id="confirm-title" className="text-base font-semibold text-slate-900">
              {title}
            </h2>
            {message && (
              <div id="confirm-message" className="mt-1.5 text-sm text-slate-600">
                {message}
              </div>
            )}
          </div>
        </div>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button ref={cancelRef} type="button" className="btn-secondary" onClick={() => onAnswer(false)}>
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={danger ? 'btn-danger' : 'btn-primary'}
            onClick={() => onAnswer(true)}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
