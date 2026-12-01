import { memo, useRef } from 'react'
import { Search, X } from 'lucide-react'

/**
 * Search field with a magnifier and a clear (×) button.
 * The × appears as soon as there is text; it empties the field and keeps the cursor in it.
 * Esc clears too (and is swallowed when it did, so it won't also close a surrounding dialog).
 */
function SearchBar({ value, onChange, placeholder = 'Search...', autoFocus = false, ariaLabel }) {
  const input = useRef(null)
  const has = !!value

  const clear = () => {
    onChange('')
    input.current?.focus()
  }

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
      <input
        ref={input}
        type="text"
        value={value}
        autoFocus={autoFocus}
        autoComplete="off"
        spellCheck={false}
        aria-label={ariaLabel || placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && has) {
            e.preventDefault()
            e.stopPropagation()
            clear()
          }
        }}
        placeholder={placeholder}
        className="input pl-9 pr-9"
      />
      {has && (
        <button
          type="button"
          onClick={clear}
          aria-label="Clear search"
          title="Clear search"
          className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

export default memo(SearchBar)
