import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import { useBlocker } from 'react-router-dom'
import { useConfirm } from './ConfirmProvider'

/**
 * Warn before half-filled work is thrown away.
 *
 * Screens and dialogs tell this provider whether they hold unsaved input (see useUnsavedChanges below).
 * While any does, three ways of losing it are caught:
 *   - closing or reloading the tab, or typing another address        -> the browser's own "Leave site?" prompt
 *   - clicking a link / menu entry / the Back button inside the app   -> our "Leave without saving?" dialog
 *   - (dialogs) closing with Esc, the X or a click outside            -> see Modal.jsx
 * Moving between tabs of the same page (only the ?query changes) is not leaving, and signing out or an
 * expired session (/login) is never blocked.
 *
 * React Router allows ONE blocker per app, so this is the only place that calls useBlocker; forms just report
 * whether they are dirty.
 */
const UnsavedContext = createContext(null)

export function UnsavedChangesProvider({ children }) {
  const confirm = useConfirm()
  const dirtyIds = useRef(new Set())

  const shouldBlock = useCallback(
    ({ currentLocation, nextLocation }) =>
      dirtyIds.current.size > 0 &&
      currentLocation.pathname !== nextLocation.pathname &&
      nextLocation.pathname !== '/login',
    []
  )
  const blocker = useBlocker(shouldBlock)

  // Ask once per blocked navigation. `blocker` is kept in a ref so a re-render (a new object each time) cannot
  // restart the question - that would drop the answer to the dialog that is already open.
  const blockerRef = useRef(blocker)
  blockerRef.current = blocker
  const blocked = blocker.state === 'blocked'
  const asking = useRef(false) // also stops React StrictMode's doubled effect from asking twice in development
  useEffect(() => {
    if (!blocked) {
      asking.current = false
      return
    }
    if (asking.current) return
    asking.current = true
    confirm({
      title: 'Leave without saving?',
      message: 'You have changes that have not been saved. If you leave this page they will be lost.',
      confirmLabel: 'Leave page',
      cancelLabel: 'Keep editing',
      tone: 'danger',
    }).then((leave) => {
      const b = blockerRef.current
      if (b.state !== 'blocked') return
      if (leave) {
        dirtyIds.current.clear() // the screens that held the input are about to go away
        b.proceed()
      } else {
        b.reset()
      }
    })
  }, [blocked, confirm])

  useEffect(() => {
    const warn = (e) => {
      if (!dirtyIds.current.size) return
      e.preventDefault()
      e.returnValue = '' // some browsers only show their prompt when this is set
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  const api = useMemo(
    () => ({
      set(id, dirty) {
        if (dirty) dirtyIds.current.add(id)
        else dirtyIds.current.delete(id)
      },
    }),
    []
  )
  return <UnsavedContext.Provider value={api}>{children}</UnsavedContext.Provider>
}

export function useUnsavedRegistry() {
  return useContext(UnsavedContext)
}
