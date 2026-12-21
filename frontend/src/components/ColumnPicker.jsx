import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Columns3, RotateCcw } from 'lucide-react'
import useAnchoredMenu from '../hooks/useAnchoredMenu'

/**
 * Dropdown of checkboxes for choosing which table columns are shown.
 * columns: [{ key, label, locked? }]  — locked columns are always on.
 *
 * The menu is rendered in a portal with `position: fixed` (same approach as <Select>), so a card with
 * `overflow-hidden`, a scrolling table wrapper or a modal can never clip it. It is capped to the room
 * left on screen (flips upwards when needed), the column list scrolls inside it, and the Reset /
 * Select all footer always stays visible. Props are unchanged.
 */
export default function ColumnPicker({ columns, visible, onChange, onReset, onSelectAll, label = 'Columns', small = false, note = '' }) {
  const [open, setOpen] = useState(false)
  const wrap = useRef(null)
  const btn = useRef(null)
  const menu = useRef(null)
  const menuId = useId()
  const style = useAnchoredMenu(btn, open, { maxHeight: 420, minWidth: 240 })

  const close = (refocus = true) => {
    setOpen(false)
    if (refocus) btn.current?.focus()
  }

  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => {
      if (wrap.current?.contains(e.target) || menu.current?.contains(e.target)) return
      setOpen(false)
    }
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.stopPropagation() // don't also close a modal behind it
      close()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const toggle = (key) => {
    onChange(visible.includes(key) ? visible.filter((k) => k !== key) : [...visible, key])
  }

  return (
    <div className="relative" ref={wrap}>
      <button
        ref={btn}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        className={small ? 'btn-secondary btn-sm' : 'btn-secondary'}
      >
        <Columns3 className={small ? 'h-3.5 w-3.5' : 'h-4 w-4'} aria-hidden="true" /> {label}
      </button>
      {open &&
        style &&
        createPortal(
          <div
            ref={menu}
            id={menuId}
            role="group"
            aria-label="Show columns"
            style={style}
            data-anchored-menu=""
            className="z-[70] flex flex-col overflow-hidden rounded-lg border border-slate-200 bg-white p-2 shadow-lg"
          >
            <p className="shrink-0 px-2 pb-1 pt-0.5 text-xs font-medium uppercase text-slate-400">Show columns</p>
            <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain [-webkit-overflow-scrolling:touch]">
              {columns.map((c) => (
                <li key={c.key}>
                  <label
                    className={`flex items-center gap-2 rounded px-2 py-1.5 text-sm ${
                      c.locked ? 'text-slate-400' : 'cursor-pointer hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={c.locked || visible.includes(c.key)}
                      disabled={c.locked}
                      onChange={() => toggle(c.key)}
                      className="h-4 w-4 rounded border-slate-300"
                    />
                    {c.label}
                  </label>
                </li>
              ))}
            </ul>
            {note && <p className="shrink-0 px-2 pt-1 text-xs text-slate-500">{note}</p>}
            <div className="mt-1 flex shrink-0 items-center justify-between gap-2 border-t border-slate-100 px-2 pt-2">
              <button type="button" onClick={onReset} className="flex items-center gap-1.5 text-xs text-primary-600 hover:underline">
                <RotateCcw className="h-3 w-3" aria-hidden="true" /> Reset to default
              </button>
              {onSelectAll && (
                <button type="button" onClick={onSelectAll} className="text-xs text-primary-600 hover:underline">
                  Select all
                </button>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}
