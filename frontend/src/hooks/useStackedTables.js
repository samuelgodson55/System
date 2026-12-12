import { useEffect } from 'react'

/**
 * Phone layout for list tables. A table with className "table-stack" turns into one small card per row on phones
 * (see index.css). This hook fills in what that layout needs, straight from the table's own header row, so no page
 * has to repeat its column names on every cell:
 *   - data-label    the column's name, shown in front of the value
 *   - data-primary  the first cell: the row's title (no label)
 *   - data-actions  the cell under an "Actions" or empty header (the buttons)
 * Cells a page already marked by hand (the inventory list) are left alone, and so are tables that are not
 * marked table-stack. On wide screens these attributes have no visual effect at all.
 */
function label(table) {
  const heads = [...table.querySelectorAll(':scope > thead > tr:first-child > th')]
  if (!heads.length) return
  const names = heads.map((th) => (th.textContent || '').trim())
  table.querySelectorAll(':scope > tbody > tr').forEach((tr) => {
    if (tr.dataset.stackDone === '1') return
    const cells = [...tr.children].filter((c) => c.tagName === 'TD')
    if (cells.some((c) => c.hasAttribute('data-label') || c.hasAttribute('data-primary'))) {
      tr.dataset.stackDone = '1' // hand-labelled by the page
      return
    }
    // a row that spans the whole table (empty message, expanded detail) is not a record
    if (cells.length !== names.length) return
    cells.forEach((td, i) => {
      const name = names[i]
      if (i === 0) td.setAttribute('data-primary', '')
      else if (!name || /^actions?$/i.test(name)) td.setAttribute('data-actions', '')
      else td.setAttribute('data-label', name)
    })
    tr.dataset.stackDone = '1'
  })
}

export function useStackedTables(rootRef, routeKey) {
  useEffect(() => {
    const root = rootRef.current
    if (!root || typeof MutationObserver === 'undefined') return undefined
    let queued = false
    const run = () => {
      queued = false
      root.querySelectorAll('table.table-stack').forEach(label)
    }
    const schedule = () => {
      if (queued) return
      queued = true
      requestAnimationFrame(run)
    }
    run()
    // rows appear as data loads, filters change and pages turn: label them as they arrive
    const mo = new MutationObserver(schedule)
    mo.observe(root, { childList: true, subtree: true })
    return () => mo.disconnect()
  }, [rootRef, routeKey])
}
