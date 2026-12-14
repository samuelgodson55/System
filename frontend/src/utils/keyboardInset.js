/**
 * On-screen keyboard awareness for phones and tablets.
 *
 * Problem: on iOS (and Android Chrome by default) the keyboard slides OVER the page without resizing it, so anything pinned
 * to the bottom (dialogs that rise from the bottom, the quick-links bar, the confirm box, notices) ends up behind it and the
 * field being typed in is hidden.
 *
 * Fix: measure how much of the layout the keyboard covers (window.visualViewport) and publish it as the CSS variable --kb
 * (pixels, 0 when there is no keyboard) and the class `kb-open` on <html>. Bottom-pinned parts lift by --kb, and the field in
 * focus is scrolled into the visible part. Nothing changes on desktop or when no keyboard is shown.
 */
const MIN_KEYBOARD_PX = 120 // smaller gaps are the browser's address bar moving, not a keyboard

/** Pixels of the layout covered by the keyboard (0 when none, or when the person has pinch-zoomed). Pure. */
export function keyboardInset({ innerHeight, height, offsetTop = 0, scale = 1 }) {
  if (![innerHeight, height].every(Number.isFinite) || scale > 1.01) return 0
  const gap = Math.round(innerHeight - height - (Number.isFinite(offsetTop) ? offsetTop : 0))
  return gap >= MIN_KEYBOARD_PX ? gap : 0
}

const FIELD = 'INPUT,TEXTAREA,SELECT,[contenteditable="true"]'

/** Start tracking. Safe to call once at start-up; returns a function that stops it. */
export function installKeyboardInset(win = typeof window === 'undefined' ? null : window) {
  const vv = win?.visualViewport
  if (!win || !vv) return () => {}
  const root = win.document.documentElement
  let timer = 0

  const update = () => {
    const kb = keyboardInset({ innerHeight: win.innerHeight, height: vv.height, offsetTop: vv.offsetTop, scale: vv.scale })
    root.style.setProperty('--kb', `${kb}px`)
    root.classList.toggle('kb-open', kb > 0)
    return kb
  }
  const reveal = (el) => {
    if (!el || typeof el.scrollIntoView !== 'function') return
    try {
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' })
    } catch {
      /* older browsers: the field stays where it is */
    }
  }
  const onFocusIn = (e) => {
    const el = e.target
    if (!el?.matches?.(FIELD) || el.type === 'checkbox' || el.type === 'radio') return
    // the keyboard takes a moment to appear; reveal the field once the visible area has settled
    win.clearTimeout(timer)
    timer = win.setTimeout(() => {
      update()
      if (win.document.activeElement === el && root.classList.contains('kb-open')) reveal(el)
    }, 320)
  }

  update()
  vv.addEventListener('resize', update)
  vv.addEventListener('scroll', update)
  win.addEventListener('orientationchange', update)
  win.document.addEventListener('focusin', onFocusIn)
  return () => {
    vv.removeEventListener('resize', update)
    vv.removeEventListener('scroll', update)
    win.removeEventListener('orientationchange', update)
    win.document.removeEventListener('focusin', onFocusIn)
    win.clearTimeout(timer)
    root.style.removeProperty('--kb')
    root.classList.remove('kb-open')
  }
}
