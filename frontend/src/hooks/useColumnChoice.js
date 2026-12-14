import { useCallback, useEffect, useMemo, useState } from 'react'

/**
 * Which table columns a person wants to see, remembered per table in this browser.
 *
 *   const cols = useColumnChoice('item_history', COLUMNS)   // COLUMNS = [{ key, label, locked?, hidden? }]
 *   <ColumnPicker columns={COLUMNS} visible={cols.visible} onChange={cols.setVisible} onReset={cols.reset} onSelectAll={cols.selectAll} />
 *   {cols.show('dept') && <th>Dept</th>}
 *
 * - `hidden: true` in a column means "off until the person turns it on"; everything else starts on, so a table looks
 *   exactly as before until somebody chooses otherwise.
 * - A saved choice is checked against the current column list on every load: a renamed / removed column can never break
 *   the table, and a column added later simply appears (unless it is `hidden`).
 * - Locked columns (and any column in `always`) cannot be hidden.
 * - If storage is unavailable (private window, blocked cookies) the choice just lasts until the page is closed.
 */
const PREFIX = 'table_columns:'

const defaults = (columns) => columns.filter((c) => !c.hidden).map((c) => c.key)

function load(storageKey, columns) {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFIX + storageKey) || 'null')
    if (!raw || !Array.isArray(raw.on)) return defaults(columns)
    const known = columns.map((c) => c.key)
    const seen = new Set(raw.seen || [])
    // a column the person has never been shown follows its default; one they have seen follows their choice
    return known.filter((k) => (seen.has(k) ? raw.on.includes(k) : !columns.find((c) => c.key === k).hidden))
  } catch {
    return defaults(columns)
  }
}

export function useColumnChoice(storageKey, columns) {
  const [visible, setVisible] = useState(() => load(storageKey, columns))

  useEffect(() => {
    try {
      localStorage.setItem(PREFIX + storageKey, JSON.stringify({ on: visible, seen: columns.map((c) => c.key) }))
    } catch {
      /* storage unavailable: the choice lasts for this visit only */
    }
  }, [storageKey, visible]) // eslint-disable-line react-hooks/exhaustive-deps

  const locked = useMemo(() => new Set(columns.filter((c) => c.locked).map((c) => c.key)), [columns])
  const show = useCallback((key) => locked.has(key) || visible.includes(key), [locked, visible])
  const reset = useCallback(() => setVisible(defaults(columns)), [columns])
  const selectAll = useCallback(() => setVisible(columns.map((c) => c.key)), [columns])
  const hiddenCount = columns.filter((c) => !locked.has(c.key) && !visible.includes(c.key)).length

  return { visible, setVisible, show, reset, selectAll, hiddenCount }
}
