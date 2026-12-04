import { useEffect, useRef } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'

// scroll positions of screens the person left, so Back / Forward returns to the same spot
const scrollMemory = new Map()

/**
 * Everything a normal website does on navigation that a single-page app has to do by hand:
 *   - canonical URL: /inventory/ -> /inventory
 *   - new screen opens at the top; Back / Forward restores the previous scroll position
 *   - #fragment links scroll to their target
 *   - keyboard + screen-reader users: focus moves to the new screen and its title is announced
 * Filters changing only the ?query do NOT steal focus or scroll (so typing in a search keeps working).
 */
export default function RouteEffects({ scroller, focusTarget, title }) {
  const location = useLocation()
  const navigate = useNavigate()
  const navType = useNavigationType()
  const first = useRef(true)
  const lastPath = useRef(location.pathname)
  const announceRef = useRef(null)

  // trailing slash -> canonical form
  useEffect(() => {
    const { pathname, search, hash } = location
    if (pathname.length > 1 && pathname.endsWith('/')) {
      navigate(`${pathname.replace(/\/+$/, '') || '/'}${search}${hash}`, { replace: true, state: location.state })
    }
  }, [location, navigate])

  // remember where this entry was scrolled to when leaving it
  useEffect(() => {
    const el = scroller.current
    const key = location.key
    return () => {
      if (el) scrollMemory.set(key, el.scrollTop)
      if (scrollMemory.size > 100) scrollMemory.delete(scrollMemory.keys().next().value)
    }
  }, [location.key, scroller])

  useEffect(() => {
    const el = scroller.current
    const pathChanged = lastPath.current !== location.pathname
    lastPath.current = location.pathname

    if (location.hash) {
      // the target may render a moment later (data still loading): retry for ~1.5s
      let tries = 0
      const seek = () => {
        const target = document.getElementById(decodeURIComponent(location.hash.slice(1)))
        if (target) return target.scrollIntoView({ block: 'start' })
        if (++tries < 30) frame = requestAnimationFrame(seek)
      }
      let frame = requestAnimationFrame(seek)
      return () => cancelAnimationFrame(frame)
    }

    if (navType === 'POP' && scrollMemory.has(location.key)) {
      const y = scrollMemory.get(location.key)
      let tries = 0
      const restore = () => {
        if (!el) return
        el.scrollTop = y
        // content is often still loading: keep trying until the page is tall enough
        if (Math.abs(el.scrollTop - y) > 2 && ++tries < 30) frame = requestAnimationFrame(restore)
      }
      let frame = requestAnimationFrame(restore)
      return () => cancelAnimationFrame(frame)
    }

    if (pathChanged && el) el.scrollTo({ top: 0 })
  }, [location.pathname, location.search, location.hash, location.key, navType, scroller])

  // accessibility: move focus to the new screen + announce it (not on first load, not on filter changes)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    if (navType === 'REPLACE') return
    const t = setTimeout(() => {
      if (announceRef.current) announceRef.current.textContent = title ? `${title}` : ''
      if (!location.hash) focusTarget.current?.focus({ preventScroll: true })
    }, 0)
    return () => clearTimeout(t)
    // only when the screen (path) changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname])

  return <div ref={announceRef} className="sr-only" role="status" aria-live="polite" aria-atomic="true" />
}
