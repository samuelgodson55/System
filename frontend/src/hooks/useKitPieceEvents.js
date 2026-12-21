import { useEffect, useState } from 'react'
import { api } from '../utils/api'

/**
 * The kit page's "sets opened / repacked" list, plus the pieces that were removed from the kit but still have history
 * (the server sends both from one read-only endpoint).
 *
 *  piece   id of one piece, or '' for the whole kit (one line per operation)
 *  stamp   anything that changes when stock changes; a new value re-reads the list
 *
 * A failure here only affects this list: the history table and the rest of the page do not depend on it.
 */
export default function useKitPieceEvents({ itemId, enabled, piece = '', page = 1, pageSize = 10, stamp = '' }) {
  const [state, setState] = useState({ events: [], total: 0, removedPieces: [], key: '' })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [lastPage, setLastPage] = useState(null) // the server's own last page, when `page` is past the end

  useEffect(() => {
    if (!enabled || !itemId) {
      setState({ events: [], total: 0, removedPieces: [], key: '' })
      return undefined
    }
    let live = true
    setLoading(true)
    setError('')
    api
      .getKitPieceEvents(itemId, { ...(piece ? { piece } : {}), limit: pageSize, offset: (page - 1) * pageSize })
      .then((res) => {
        if (!live) return
        const total = res.total || 0
        const pages = Math.max(1, Math.ceil(total / pageSize))
        setLastPage(page > pages ? pages : null)
        setState({ events: res.events || [], total, removedPieces: res.removedPieces || [], key: `${itemId}|${piece}` })
      })
      .catch((e) => live && setError(e.message || 'Failed to load'))
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
  }, [itemId, enabled, piece, page, pageSize, stamp])

  // rows that belong to another kit / piece than the one now asked for are never handed out (they would sit under the wrong heading)
  const current = state.key === `${itemId}|${piece}`
  return { events: current ? state.events : [], total: current ? state.total : 0, removedPieces: state.removedPieces, loading, error, lastPage }
}
