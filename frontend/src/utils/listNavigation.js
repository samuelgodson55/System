/**
 * Index arithmetic for keyboard-navigable lists (used by hooks/useListNavigation).
 * `isDisabled(index)` marks rows that are shown but cannot be chosen; they are stepped over.
 */

const none = () => false

/** The first row that can be chosen, or -1 when there is none. */
export function firstEnabled(count, isDisabled = none) {
  for (let i = 0; i < count; i++) if (!isDisabled(i)) return i
  return -1
}

/** One row down (dir = 1) or up (dir = -1) from `current`, wrapping around at either end. */
export function stepIndex(current, dir, count, isDisabled = none) {
  if (count <= 0) return -1
  let i = current < 0 ? (dir > 0 ? -1 : count) : current
  for (let tried = 0; tried < count; tried++) {
    i = (i + dir + count) % count
    if (!isDisabled(i)) return i
  }
  return -1
}

/** Several rows at once (Page Up / Page Down). Stops at the ends instead of wrapping. */
export function jumpIndex(current, delta, count, isDisabled = none) {
  const dir = Math.sign(delta)
  let at = current
  for (let moved = 0; moved < Math.abs(delta); moved++) {
    const next = stepIndex(at, dir, count, isDisabled)
    if (next < 0 || (at >= 0 && (next - at) * dir <= 0)) break
    at = next
  }
  return at
}
