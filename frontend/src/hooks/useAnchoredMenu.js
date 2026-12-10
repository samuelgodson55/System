import { useCallback, useLayoutEffect, useRef, useState } from 'react'

const GAP = 4 // px between the field and its menu
const MARGIN = 8 // px always kept clear of the screen edge

/**
 * Positions a drop-down menu against its field so it can never run off the screen.
 *
 * The menu is meant to be rendered in a portal with `position: fixed` (so a modal or a scrolling
 * card can't clip it). Its height is capped to the room actually available: it opens downwards
 * when there is space, flips upwards when there is clearly more room above, and scrolls inside
 * itself for anything longer. The position follows the field on scroll / resize.
 *
 * Scrolling *inside* the menu (wheel, touch, dragging its scrollbar) never re-measures: the menu
 * (or any ancestor) carries `data-anchored-menu`, and scroll events from there are ignored.
 * Measurements are batched to one per animation frame and skipped when nothing moved.
 *
 *   anchorRef   ref to the field the menu hangs from
 *   open        boolean – nothing is measured while closed
 *   maxHeight   the tallest the menu may ever be (px)
 *   minWidth    the narrowest the menu may be (px) – lets a narrow filter show long names
 */
export default function useAnchoredMenu(anchorRef, open, { maxHeight = 288, minWidth = 0 } = {}) {
  const [style, setStyle] = useState(null)

  const measure = useCallback(() => {
    const el = anchorRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const vv = window.visualViewport
    const vh = vv ? vv.height : window.innerHeight
    const vw = vv ? vv.width : window.innerWidth

    const below = vh - r.bottom - GAP - MARGIN
    const above = r.top - GAP - MARGIN
    // open upwards only when downwards is cramped AND upwards is roomier
    const up = below < Math.min(maxHeight, 200) && above > below
    const room = Math.max(96, up ? above : below)

    const width = Math.min(Math.max(r.width, minWidth), vw - MARGIN * 2)
    const left = Math.max(MARGIN, Math.min(r.left, vw - width - MARGIN))

    const next = {
      position: 'fixed',
      left,
      width,
      maxHeight: Math.min(maxHeight, room),
      ...(up ? { bottom: vh - r.top + GAP } : { top: r.bottom + GAP }),
    }
    // identical position -> keep the old object so nothing re-renders
    setStyle((prev) =>
      prev &&
      prev.left === next.left &&
      prev.width === next.width &&
      prev.maxHeight === next.maxHeight &&
      prev.top === next.top &&
      prev.bottom === next.bottom
        ? prev
        : next
    )
  }, [anchorRef, maxHeight, minWidth])

  const frame = useRef(0)

  useLayoutEffect(() => {
    if (!open) {
      setStyle(null)
      return undefined
    }
    measure()
    const schedule = (e) => {
      // the menu's own scrolling must not trigger a re-measure (that is what made it unscrollable)
      if (e?.type === 'scroll' && e.target instanceof Element && e.target.closest('[data-anchored-menu]')) return
      if (frame.current) return
      frame.current = requestAnimationFrame(() => {
        frame.current = 0
        measure()
      })
    }
    // capture = also fires for scrolling inside a modal or any other scroll container
    window.addEventListener('scroll', schedule, true)
    window.addEventListener('resize', schedule)
    window.visualViewport?.addEventListener('resize', schedule)
    return () => {
      window.removeEventListener('scroll', schedule, true)
      window.removeEventListener('resize', schedule)
      window.visualViewport?.removeEventListener('resize', schedule)
      if (frame.current) cancelAnimationFrame(frame.current)
      frame.current = 0
    }
  }, [open, measure])

  return style
}
