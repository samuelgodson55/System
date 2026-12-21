import { useCallback, useEffect, useRef, useState } from 'react'
import { api, getActiveSiteId } from '../utils/api'

// The saved recipient list is the same for every screen that offers it (Issue, Receive, Bulk issue, edit history…).
// The last copy is kept per site and shared: a screen shows it at once and re-reads the list quietly in the background
// (so a rename or merge made elsewhere is picked up within moments), while requests made at the same time, or within
// a few seconds of each other, share ONE download instead of each fetching up to 5,000 names.
const FRESH_MS = 5_000
const cache = new Map() // siteId -> { list, at }
const inflight = new Map() // siteId -> Promise (one request at a time per site)

function fetchList(site) {
  if (!inflight.has(site)) {
    const p = api
      .getRecipients()
      .then((list) => {
        cache.set(site, { list, at: Date.now() })
        return list
      })
      .finally(() => inflight.delete(site))
    inflight.set(site, p)
  }
  return inflight.get(site)
}

/**
 * The saved recipient list (A–Z) for pick-lists. `reload` re-reads it after an issue or an edit.
 * `enabled: false` skips the request for forms that do not need a recipient.
 */
export function useRecipients({ enabled = true } = {}) {
  const site = getActiveSiteId()
  const cached = cache.get(site)
  const [recipients, setRecipients] = useState(cached?.list || [])
  const [loading, setLoading] = useState(enabled && !cached)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const reload = useCallback(async () => {
    const key = getActiveSiteId()
    try {
      const list = await fetchList(key)
      if (alive.current) setRecipients(list)
    } catch (e) {
      // the pick-list is a convenience: typing a name still works if it cannot be loaded
      console.error(e)
    } finally {
      if (alive.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    const hit = cache.get(getActiveSiteId())
    if (hit) setRecipients(hit.list) // show what is known straight away
    if (!hit || Date.now() - hit.at > FRESH_MS) reload()
    else setLoading(false)
  }, [enabled, reload])

  return { recipients, loading, reload }
}
