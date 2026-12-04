import { useCallback } from 'react'
import { useConfirm } from '../components/ConfirmProvider'

/**
 * Closing something that holds typed input (a dialog, a panel): ask first, and only then call onClose.
 *   const requestClose = useCloseGuard(dirty, onClose)
 * `busy` (a save is running) ignores the request so the dialog cannot vanish under it.
 */
export function useCloseGuard(dirty, onClose, busy = false) {
  const confirm = useConfirm()
  return useCallback(async () => {
    if (busy) return
    if (dirty) {
      const discard = await confirm({
        title: 'Discard your changes?',
        message: 'What you entered here has not been saved.',
        confirmLabel: 'Discard',
        cancelLabel: 'Keep editing',
        tone: 'danger',
      })
      if (!discard) return
    }
    onClose?.()
  }, [busy, dirty, confirm, onClose])
}
