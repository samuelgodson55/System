import { useEffect, useState } from 'react'
import { api } from '../utils/api'
import { addDaysStr } from '../utils/occurredAt'
import { DUE_CHANGED } from '../utils/due'

const NONE = { overdue: 0, dueSoon: 0, lines: [], loaded: false, error: false }

/**
 * Due-soon / overdue figures for the current site. Read again whenever `changeKey` changes (a save updates the item list),
 * when a date is edited, when the window gets focus, and every 10 minutes (so the day rolls over on a screen left open).
 */
export function useDueReminders(enabled, siteKey, changeKey) {
  const [data, setData] = useState({ ...NONE, siteKey })
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const again = () => setTick((n) => n + 1)
    window.addEventListener(DUE_CHANGED, again)
    window.addEventListener('focus', again)
    const timer = setInterval(again, 10 * 60_000)
    return () => {
      window.removeEventListener(DUE_CHANGED, again)
      window.removeEventListener('focus', again)
      clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    if (!enabled) return undefined
    let live = true
    const wait = setTimeout(() => {
      api.getDue(addDaysStr(0))
        .then((r) => live && setData({ ...r, siteKey, loaded: true, error: false }))
        .catch(() => live && setData((d) => ({ ...(d.siteKey === siteKey ? d : NONE), siteKey, error: true })))
    }, 400)
    return () => { live = false; clearTimeout(wait) }
  }, [enabled, siteKey, changeKey, tick])

  // never show another site's figures while the new ones are on their way
  return enabled && data.siteKey === siteKey ? data : NONE
}
