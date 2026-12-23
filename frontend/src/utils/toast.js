/**
 * Tiny provider-free notice channel. Anything (including code that outlives the screen that started it,
 * such as a background save that finished after the person moved on) can call toast.success(...) and
 * <Toaster /> in the layout shows it.
 *
 *   toast.success('Issued 5 × Drill to Sam', { action: { label: 'Undo', onClick: async () => {...} } })
 *   toast.error('Could not save')               // errors stay until dismissed
 *   const id = toast.info('Working…'); toast.dismiss(id)
 *
 * Options
 *             A button labelled 'Undo' turns the notice into a banner that stays (see UNDO_BANNER_MS).
 *   action    { label, onClick }  a button on the notice. onClick may be async: the button shows a busy state
 *             while it runs; the notice closes when it finishes (it stays if onClick throws, so the
 *             person can read the reason - show it with toast.error). Return `false` to keep the notice.
 *   duration  ms before it closes by itself (default 5 s; 8 s when it carries an action). 0 = stay.
 *   sticky    stay until dismissed (the default for errors)
 *   key       a newer notice with the same key replaces the older one (default: the message text)
 *
 * `message` may be text or React nodes (e.g. with <strong>item names</strong>).
 */
let nextId = 1
const listeners = new Set()

export const DEFAULT_DURATION_MS = 5000
export const ACTION_DURATION_MS = 8000
/** An "Undo" notice is a banner above the page (components/UndoBanners.jsx), not a short toast. It lasts as long as the
 *  server accepts an Undo of a stock entry (5 minutes, backend services/undo.js), less a little for the round trip. */
export const UNDO_BANNER_MS = 290_000

function emit(event) {
  listeners.forEach((l) => l(event))
}

function push(kind, message, { sticky = false, duration, action, key } = {}) {
  const banner = action?.label === 'Undo' && typeof action.onClick === 'function'
  const note = {
    id: nextId++,
    kind,
    message,
    // two saves with the same wording are still two things to undo, so banners are not merged by their text
    key: key ?? (!banner && typeof message === 'string' ? message : null),
    banner,
    action: action && typeof action.onClick === 'function' ? action : null,
    duration: banner ? UNDO_BANNER_MS : sticky || duration === 0 ? 0 : duration ?? (action ? ACTION_DURATION_MS : DEFAULT_DURATION_MS),
  }
  emit({ type: 'add', note })
  return note.id
}

export const toast = {
  error: (message, opts) => push('error', message, { sticky: true, ...opts }), // errors stay until dismissed
  info: (message, opts) => push('info', message, opts),
  success: (message, opts) => push('success', message, opts),
  dismiss: (id) => emit({ type: 'dismiss', id }),
}

export function subscribeToasts(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
