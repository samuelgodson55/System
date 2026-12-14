import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  Sparkles, Compass, LayoutDashboard, Package, ArrowLeftRight, ClipboardCheck, AlertTriangle, Calendar,
  FileDown, ShieldCheck, Settings, KeyRound, PartyPopper, X, ChevronLeft, ChevronRight, ArrowUpRight, Check,
} from 'lucide-react'
import { api } from '../utils/api'
import { useAuth } from '../context/AuthContext'
import { stepsForRole } from '../utils/tourSteps'

const ICONS = { Sparkles, Compass, LayoutDashboard, Package, ArrowLeftRight, ClipboardCheck, AlertTriangle, Calendar, FileDown, ShieldCheck, Settings, KeyRound, PartyPopper }

const TourContext = createContext({ startTour: () => {}, running: false })
export const useTour = () => useContext(TourContext)

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * The welcome tour for staff and admins.
 *
 *  - Opens by itself ONCE per account (until it is finished or skipped; the server remembers, so it does
 *    not come back on another phone or after clearing the browser).
 *  - useTour().startTour() replays it any time: from the menu and from My profile.
 *  - Never opens over the forced "change your temporary password" screen or the login page.
 *
 * On a phone it is a bottom sheet (thumb-reachable buttons); on larger screens a centred card.
 */
export function TourProvider({ children }) {
  const { user, updateSession } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [open, setOpen] = useState(false)
  const [index, setIndex] = useState(0)
  const autoShownFor = useRef(null) // user id the automatic first-run tour was already offered to, this session
  const panelRef = useRef(null)

  const steps = useMemo(() => stepsForRole(user?.role), [user?.role])

  const startTour = useCallback(() => {
    setIndex(0)
    setOpen(true)
  }, [])

  // First run: offer it once, shortly after the screen has settled
  const eligible = !!user && !user.tourSeen && !user.mustChangePassword && location.pathname !== '/login'
  useEffect(() => {
    if (!eligible || autoShownFor.current === user.id) return undefined
    const t = setTimeout(() => {
      autoShownFor.current = user.id
      startTour()
    }, 600)
    return () => clearTimeout(t)
  }, [eligible, user?.id, startTour])

  // signing out closes it
  useEffect(() => {
    if (!user) setOpen(false)
  }, [user])

  const finish = useCallback(() => {
    setOpen(false)
    // Remember it (first time only). A failure here is harmless: autoShownFor stops it reopening this session.
    if (user && !user.tourSeen) {
      updateSession(null, { ...user, tourSeen: true })
      api.setTourSeen(true).catch(() => {})
    }
  }, [user, updateSession])

  // keyboard focus + page scroll lock while open
  useEffect(() => {
    if (!open) return undefined
    const opener = document.activeElement
    document.body.style.overflow = 'hidden'
    panelRef.current?.focus({ preventScroll: true })
    return () => {
      document.body.style.overflow = ''
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus({ preventScroll: true })
    }
  }, [open])

  const last = steps.length - 1
  const step = steps[Math.min(index, last)]

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      finish()
    } else if (e.key === 'ArrowRight' && index < last) {
      setIndex((i) => i + 1)
    } else if (e.key === 'ArrowLeft' && index > 0) {
      setIndex((i) => i - 1)
    } else if (e.key === 'Tab' && panelRef.current) {
      const nodes = [...panelRef.current.querySelectorAll(FOCUSABLE)].filter((n) => n.offsetParent !== null)
      if (!nodes.length) return
      const first = nodes[0]
      const lastNode = nodes[nodes.length - 1]
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
        e.preventDefault()
        lastNode.focus()
      } else if (!e.shiftKey && document.activeElement === lastNode) {
        e.preventDefault()
        first.focus()
      }
    }
  }

  const value = useMemo(() => ({ startTour, running: open }), [startTour, open])
  const Icon = step ? ICONS[step.icon] || Sparkles : Sparkles

  return (
    <TourContext.Provider value={value}>
      {children}
      {open && step && (
        <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center sm:p-4" style={{ bottom: 'var(--kb, 0px)' }} onKeyDown={onKeyDown}>
          <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-[1px]" onClick={finish} aria-hidden="true" />
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="tour-title"
            tabIndex={-1}
            className="relative flex max-h-[92dvh] w-full flex-col rounded-t-2xl bg-white shadow-2xl outline-none focus-visible:ring-0 sm:max-w-md sm:rounded-2xl"
            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          >
            <div className="flex items-center justify-between gap-3 px-5 pt-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400" aria-live="polite">
                Step {index + 1} of {steps.length}
              </p>
              <button
                type="button"
                onClick={finish}
                className="-mr-2 inline-flex min-h-[44px] items-center gap-1 rounded-lg px-2 text-sm font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700"
              >
                {index === last ? 'Close' : 'Skip tour'} <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="overflow-y-auto px-5 pb-2 pt-1">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-primary-50 text-primary-600">
                <Icon className="h-6 w-6" aria-hidden="true" />
              </div>
              <h2 id="tour-title" className="text-lg font-semibold text-slate-900">{step.title}</h2>
              <p className="mt-1 text-sm text-slate-600">{step.body}</p>
              <ul className="mt-3 space-y-2">
                {step.points.map((p) => (
                  <li key={p} className="flex gap-2 text-sm text-slate-700">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary-500" aria-hidden="true" />
                    <span>{p}</span>
                  </li>
                ))}
              </ul>
              {step.to && (
                <button
                  type="button"
                  onClick={() => {
                    finish()
                    navigate(step.to)
                  }}
                  className="mt-4 inline-flex min-h-[44px] items-center gap-1 text-sm font-medium text-primary-700 hover:underline"
                >
                  Open {step.toLabel} <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-3">
              <div className="flex items-center gap-1.5" aria-hidden="true">
                {steps.map((s, i) => (
                  <span key={s.id} className={`h-1.5 rounded-full transition-all ${i === index ? 'w-5 bg-primary-600' : 'w-1.5 bg-slate-200'}`} />
                ))}
              </div>
              <div className="flex items-center gap-2">
                {index > 0 && (
                  <button type="button" className="btn-secondary min-h-[44px]" onClick={() => setIndex((i) => i - 1)}>
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Back
                  </button>
                )}
                {index < last ? (
                  <button type="button" className="btn-primary min-h-[44px]" onClick={() => setIndex((i) => i + 1)} autoFocus>
                    Next <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                ) : (
                  <button type="button" className="btn-primary min-h-[44px]" onClick={finish} autoFocus>
                    Done
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </TourContext.Provider>
  )
}
