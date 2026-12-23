import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { firstEnabled, jumpIndex, stepIndex } from '../utils/listNavigation'

const PAGE = 5

/**
 * Arrow-key selection for a search box with a list of results (the ARIA "combobox" pattern).
 * Focus stays in the search box, so typing carries on while a row is highlighted.
 *
 *   ↓ / ↑             move the highlight (wraps around; rows that cannot be chosen are skipped)
 *   Page Down / Up    move five rows
 *   Enter             choose the highlighted row
 *
 * Mouse movement moves the same highlight, so mouse and keyboard never disagree.
 *
 *  count        number of rows shown
 *  isDisabled   (index) => true for a row that cannot be chosen
 *  onSelect     (index) => choose that row
 *  resetKey     the highlight returns to the first row when this changes (the search text, a filter)
 *  open         false while the list is hidden
 *
 * Returns { active, moved, inputProps, listProps, optionProps(index) }.
 * `moved` is true once the person has steered the highlight themselves.
 */
export default function useListNavigation({ count, isDisabled, onSelect, resetKey = '', open = true }) {
  const id = useId()
  const listId = `${id}list`
  const optionId = (i) => `${id}opt-${i}`
  const [state, setState] = useState({ key: resetKey, index: null })
  const fromKeyboard = useRef(false)

  // a highlight chosen for an earlier search (or a row that has since gone or been blocked) does not count
  const chosen = state.key === resetKey ? state.index : null
  const moved = chosen !== null && chosen < count && !isDisabled?.(chosen)
  const active = !open ? -1 : moved ? chosen : firstEnabled(count, isDisabled)

  // forget the old position for good, so that typing and then deleting a letter does not bring it back
  if (state.key !== resetKey) setState({ key: resetKey, index: null })

  // keep the highlighted row in view - only after a key press, so the mouse never makes the list jump
  useEffect(() => {
    if (!fromKeyboard.current || active < 0) return
    fromKeyboard.current = false
    document.getElementById(`${id}opt-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [id, active])

  const onKeyDown = useCallback(
    (e) => {
      if (!open || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      let next
      if (e.key === 'ArrowDown') next = stepIndex(active, 1, count, isDisabled)
      else if (e.key === 'ArrowUp') next = stepIndex(active, -1, count, isDisabled)
      else if (e.key === 'PageDown') next = jumpIndex(active, PAGE, count, isDisabled)
      else if (e.key === 'PageUp') next = jumpIndex(active, -PAGE, count, isDisabled)
      else if (e.key === 'Enter' && onSelect && active >= 0) {
        e.preventDefault() // choosing from the list must not submit a surrounding form
        onSelect(active)
        return
      } else return
      e.preventDefault() // the arrows move the highlight, not the text cursor or the page
      if (next < 0) return
      fromKeyboard.current = true
      setState({ key: resetKey, index: next })
    },
    [open, active, count, isDisabled, onSelect, resetKey]
  )

  return {
    active,
    moved,
    inputProps: {
      role: 'combobox',
      'aria-expanded': open && count > 0,
      'aria-controls': open ? listId : undefined,
      'aria-autocomplete': 'list',
      'aria-activedescendant': active >= 0 ? optionId(active) : undefined,
      onKeyDown,
    },
    listProps: { id: listId, role: 'listbox' },
    optionProps: (i) => ({
      id: optionId(i),
      role: 'option',
      'aria-selected': i === active,
      tabIndex: -1, // reached with the arrow keys; Tab moves on past the list
      onMouseMove: () => {
        if (i !== active && !isDisabled?.(i)) setState({ key: resetKey, index: i })
      },
    }),
  }
}
