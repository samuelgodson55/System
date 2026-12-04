import { useCallback, useEffect, useId } from 'react'
import { useUnsavedRegistry } from '../components/UnsavedChanges'

/**
 * Report that this screen / dialog holds input that has not been saved.
 *
 *   const { markSaved } = useUnsavedChanges(isDirty)
 *
 * `isDirty` should be true only while the person has typed or chosen something that would be lost (compare
 * with the empty / loaded values rather than "any state set"). Call markSaved() right before navigating away
 * after a successful save, so the warning cannot fire for work that was just saved.
 */
export function useUnsavedChanges(dirty) {
  const registry = useUnsavedRegistry()
  const id = useId()
  useEffect(() => {
    if (!registry) return undefined
    registry.set(id, !!dirty)
    return () => registry.set(id, false)
  }, [registry, id, dirty])
  const markSaved = useCallback(() => registry?.set(id, false), [registry, id])
  return { markSaved }
}
