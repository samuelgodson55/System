import { useCallback, useEffect, useState } from 'react'
import { api } from '../utils/api'
import { useInventory } from '../context/InventoryContext'

const NONE = { data: null, error: '', id: null }

/**
 * The request list of one event compared with what has been issued. Read-only and re-read when a background save
 * finishes, so the figures include the entry that was just booked. A failure only sets `error`; callers never block on it.
 */
export function useEventRequests(eventId) {
  const { pendingWrites } = useInventory()
  const [state, setState] = useState(NONE)
  const [nonce, setNonce] = useState(0)
  const idle = pendingWrites === 0

  useEffect(() => {
    if (!eventId) {
      setState(NONE)
      return undefined
    }
    if (!idle) return undefined // re-run when the save in flight has landed
    let live = true
    api
      .getEventRequests(eventId)
      .then((data) => live && setState({ data, error: '', id: eventId }))
      .catch((err) => live && setState({ data: null, error: err?.message || 'Could not check the request list', id: eventId }))
    return () => {
      live = false
    }
  }, [eventId, idle, nonce])

  const reload = useCallback(() => setNonce((n) => n + 1), [])
  const mine = state.id === eventId // never show one event's figures under another
  return { data: mine ? state.data : null, error: mine ? state.error : '', loading: !!eventId && !mine, reload, setData: (data) => setState({ data, error: '', id: eventId }) }
}
