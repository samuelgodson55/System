import { useEffect } from 'react'

/** Sets the browser tab title for screens outside the main layout (the login page). */
export function usePageTitleSimple(title) {
  useEffect(() => {
    const previous = document.title
    document.title = title ? `${title} · Inventory Manager` : 'Inventory Manager'
    return () => {
      document.title = previous
    }
  }, [title])
}
