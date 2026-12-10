import { createContext, useContext, useEffect } from 'react'

/** Lets a screen name itself (e.g. the item or event being viewed) for the tab title and breadcrumbs. */
export const PageMetaContext = createContext({ setLabel: () => {} })

/** usePageTitle(item?.name) - pass nothing/undefined while loading and the route's generic title is used. */
export function usePageTitle(label) {
  const { setLabel } = useContext(PageMetaContext)
  useEffect(() => {
    setLabel(label || null)
    return () => setLabel(null)
  }, [label, setLabel])
}
