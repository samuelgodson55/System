/**
 * Keyboard flow for forms.
 *
 *   <form onSubmit={…} onKeyDown={enterFlow}>
 *
 *   Enter       in a text / number / date field moves to the NEXT field; in the LAST field it submits.
 *   Ctrl/⌘+Enter submits from anywhere (including a notes box, where plain Enter types a new line).
 *
 * Designed to be safe to drop onto an existing form:
 *   - it does nothing when a child already handled the key (open dropdowns / comboboxes use Enter to
 *     pick an option and call preventDefault, so picking never advances or submits),
 *   - it never fires while an IME is composing text, or on buttons, links, checkboxes and radios,
 *   - an empty REQUIRED field is not skipped: the browser's own message is shown instead (or, on a noValidate form,
 *     the form is submitted so its inline messages appear),
 *   - a disabled submit button (a save already in flight) is respected, so Enter cannot double-submit,
 *   - textareas keep Enter = new line, and are not auto-advanced into (reach them with Tab or a click),
 *   - a field can opt out of being a stop with data-enter-skip.
 */

const TEXT_LIKE = new Set([
  'text', 'number', 'search', 'email', 'tel', 'url', 'password', 'date', 'time', 'datetime-local', 'month', 'week', '',
])

const isVisible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)

/** A field Enter may stop on: enabled, visible, keyboard-reachable, and a real input control. */
function isStop(el) {
  if (!el || el.disabled || el.readOnly || el.tabIndex < 0) return false
  if (el.hasAttribute('data-enter-skip')) return false
  if (!isVisible(el)) return false
  const tag = el.tagName
  if (tag === 'INPUT') return TEXT_LIKE.has((el.getAttribute('type') || 'text').toLowerCase())
  if (tag === 'SELECT') return true
  // the app's custom dropdown (Select.jsx) is a <button role="combobox">
  return tag === 'BUTTON' && el.getAttribute('role') === 'combobox'
}

function submitForm(form) {
  const submit = form.querySelector('button[type="submit"], input[type="submit"]')
  if (submit?.disabled) return // a save is already running (or the form is not ready)
  if (typeof form.requestSubmit === 'function') form.requestSubmit()
  else submit?.click()
}

export function enterFlow(e) {
  if (e.key !== 'Enter' || e.defaultPrevented || e.nativeEvent?.isComposing || e.keyCode === 229) return
  if (e.altKey || e.shiftKey) return
  const form = e.currentTarget
  const el = e.target
  if (!form || form.tagName !== 'FORM' || !el || !form.contains(el)) return

  // Ctrl/⌘+Enter: submit right now, wherever the cursor is
  if (e.ctrlKey || e.metaKey) {
    if (el.tagName === 'BUTTON' && el.type !== 'submit') return
    e.preventDefault()
    submitForm(form)
    return
  }

  // only plain text-like inputs take part (buttons keep their own Enter = click; textareas = new line)
  if (el.tagName !== 'INPUT' || !TEXT_LIKE.has((el.getAttribute('type') || 'text').toLowerCase())) return
  // an open combobox owns Enter
  if (el.getAttribute('role') === 'combobox' && el.getAttribute('aria-expanded') === 'true') return

  e.preventDefault() // stop the browser's implicit "submit on Enter" - we decide below

  if (el.required && !String(el.value).trim()) {
    // forms with inline messages (noValidate) show them on submit; others use the browser's own bubble
    if (form.noValidate) submitForm(form)
    else el.reportValidity?.()
    return
  }

  const fields = Array.from(form.elements).filter((f) => f === el || isStop(f))
  const next = fields[fields.indexOf(el) + 1]
  if (next) {
    next.focus()
    if (next.tagName === 'INPUT' && typeof next.select === 'function') {
      try {
        next.select() // typing replaces the old value instead of appending to it
      } catch {
        /* some input types do not support select() */
      }
    }
    return
  }
  submitForm(form)
}
