import { useCallback, useRef } from 'react'
import { toast } from '../utils/toast'
import { useInventory } from '../context/InventoryContext'
import { useSite } from '../context/SiteContext'

/**
 * The confirmation notice after a save, with an "Undo" button for a few seconds:
 *
 *   const notify = useUndoToast()
 *   notify({
 *     message: <>Issued <strong>5 × Drill</strong> to Sam</>,
 *     ids: saved.ids,                                   // ledger lines the save wrote (omit = no Undo button)
 *     predictions: [{ itemId, type: 'issue', quantity }], // optional: stock figure moves back instantly
 *     undoneMessage: '5 × Drill is back in stock',
 *     onUndone: () => reload(),                         // refresh whatever shows the old figures
 *   })
 *
 * Undo is checked by the server (only your own recent entries; nothing that has since been returned or
 * used up), so a refusal is shown with its reason instead of silently doing nothing.
 */
export function useUndoToast() {
  const { undoTransactions } = useInventory()
  const { siteKey, activeSite } = useSite()
  const siteRef = useRef(siteKey)
  siteRef.current = siteKey

  return useCallback(
    ({ message, ids, predictions, itemIds, undoneMessage = 'The entry was taken back and stock restored.', onUndone }) => {
      const startedIn = siteRef.current
      const siteName = activeSite?.name
      const canUndo = Array.isArray(ids) && ids.length > 0
      toast.success(message, {
        key: canUndo ? `undo:${ids.join(',')}` : undefined,
        action: canUndo
          ? {
              label: 'Undo',
              onClick: async () => {
                if (siteRef.current !== startedIn) {
                  toast.error(`Switch back to ${siteName || 'the site you saved this in'} to undo it.`)
                  return false
                }
                try {
                  await undoTransactions(ids, { predictions, itemIds })
                } catch (e) {
                  toast.error(`Could not undo: ${e.message || 'the server refused it'}`)
                  return e.status && e.status < 500 ? undefined : false // no answer, or a server fault: keep Undo for another try
                }
                toast.info(undoneMessage)
                onUndone?.()
              },
            }
          : undefined,
      })
    },
    [undoTransactions, activeSite?.name]
  )
}
