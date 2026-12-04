import { useCallback, useMemo, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'

/**
 * Keeps screen state (filters, search text, page, tab, date) in the address bar so that
 *   - every view can be bookmarked, shared or opened in a new tab,
 *   - the browser Back / Forward buttons step through what the person actually did,
 *   - a refresh keeps them where they were.
 *
 *   const [{ q, page }, setParams] = useUrlParams({ q: '', page: '1' })
 *   setParams({ q: 'drill', page: 1 })                 // one atomic URL change (new history entry)
 *   setParams({ q: 'drill' }, { replace: true })       // typing: refine without flooding history
 *
 * A value equal to its default is removed from the URL, so addresses stay short and canonical
 * (`/inventory`, not `/inventory?page=1&q=`). Unknown params already in the URL are preserved.
 * `defaults` should be a module-level constant.
 */
export function useUrlParams(defaults) {
  const [sp, setSp] = useSearchParams()
  const defaultsRef = useRef(defaults)

  const values = useMemo(() => {
    const out = {}
    for (const key of Object.keys(defaultsRef.current)) out[key] = sp.get(key) ?? defaultsRef.current[key]
    return out
  }, [sp])

  const update = useCallback(
    (patch, { replace = false } = {}) => {
      setSp(
        (prev) => {
          const next = new URLSearchParams(prev)
          for (const [key, value] of Object.entries(patch)) {
            const empty = value === undefined || value === null || value === '' || value === false
            if (empty || String(value) === String(defaultsRef.current[key] ?? '')) next.delete(key)
            else next.set(key, value === true ? '1' : String(value))
          }
          return next
        },
        { replace }
      )
    },
    [setSp]
  )

  return [values, update]
}

/** "3" -> 3; anything that is not a positive whole number -> 1 (a hand-edited URL must not break the page). */
export const toPage = (value) => {
  const n = Number.parseInt(value, 10)
  return Number.isFinite(n) && n > 0 ? n : 1
}

/** Value if it is one of the allowed options, otherwise the fallback (guards against hand-edited URLs). */
export const oneOf = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback)
