import { useEffect, useRef, useState } from 'react'
import { Calendar } from 'lucide-react'
import { DATE_EXAMPLE, DATE_PLACEHOLDER, formatDateText, parseDateText } from '../utils/dateInput'

/**
 * Date box used everywhere in the app (replaces the browser's own date input).
 *
 * The browser draws a date input in the device's regional format, and where the month is written as a name an empty box reads
 * "dd-----yyyy": the month looks missing. This box always shows the month spelled out (06-Dec-2026), accepts the usual ways of
 * typing a date, and still opens the browser's calendar from the button.
 *
 * Drop-in for <input type="date">: `value` is 'YYYY-MM-DD' (or ''), and `onChange` is called with { target: { value } } using
 * the same 'YYYY-MM-DD' / '' strings, so existing handlers keep working. Also supports min, max, required, disabled, id, name,
 * aria-label and autoFocus. `className` styles the text box; `wrapperClassName` the outer element.
 *
 * Behaviour: a complete date (4-digit year) is passed up as it is typed; on leaving the box a short year (26) is completed, the
 * text is tidied to 06-Dec-2026, and text that is not a real date (or is outside min / max) is flagged and reported as '' so a
 * stale date can never be submitted by mistake. A change made from outside (e.g. choosing an existing event) always wins.
 */
export default function DateInput({
  value = '', onChange, min, max, required = false, disabled = false,
  className = 'input', wrapperClassName = '', placeholder = DATE_PLACEHOLDER, ...rest
}) {
  const iso = String(value ?? '').slice(0, 10)
  const [text, setText] = useState(() => formatDateText(iso))
  const [bad, setBad] = useState(false)
  const [tick, setTick] = useState(0) // bumped on blur so the text is re-tidied from the (possibly parent-adjusted) value
  const focused = useRef(false)
  const lastEmitted = useRef(iso)
  const textRef = useRef(null)
  const pickerRef = useRef(null)

  const emit = (v) => {
    lastEmitted.current = v
    onChange?.({ target: { value: v, name: rest.name } })
  }
  const inRange = (d) => !(min && d < min) && !(max && d > max)
  const problem = `Enter a date like ${DATE_EXAMPLE}${min || max ? ` (${min ? `not before ${formatDateText(min)}` : ''}${min && max ? ', ' : ''}${max ? `not after ${formatDateText(max)}` : ''})` : ''}`

  // keep the text in step with the value: a change from outside always wins; while typing, the person's text is left alone
  useEffect(() => {
    if (iso !== lastEmitted.current) {
      lastEmitted.current = iso
      setBad(false)
      setText(formatDateText(iso))
      return
    }
    if (!focused.current && !bad) setText(formatDateText(iso))
  }, [iso, tick]) // eslint-disable-line react-hooks/exhaustive-deps

  // a form with this box cannot be submitted while the text is not a real date (the browser shows the message)
  useEffect(() => { textRef.current?.setCustomValidity(bad ? problem : '') }, [bad, problem])

  const onType = (e) => {
    const t = e.target.value
    setText(t)
    const d = parseDateText(t, { shortYear: false })
    if (d && inRange(d)) {
      setBad(false)
      if (d !== iso) emit(d)
    }
  }

  const onBlur = () => {
    focused.current = false
    const t = text.trim()
    if (!t) {
      setBad(false)
      if (iso) emit('')
    } else {
      const d = parseDateText(t)
      if (d && inRange(d)) {
        setBad(false)
        if (d !== iso) emit(d)
      } else {
        setBad(true)
        if (iso) emit('')
      }
    }
    setTick((n) => n + 1)
  }

  const openPicker = () => {
    const el = pickerRef.current
    if (!el || disabled) return
    try {
      if (typeof el.showPicker === 'function') el.showPicker()
      else el.click()
    } catch {
      el.focus()
      el.click()
    }
  }

  return (
    <div className={`relative ${wrapperClassName}`}>
      <input
        ref={textRef}
        type="text"
        inputMode="text"
        autoComplete="off"
        className={`${className} pr-9 ${bad ? 'input-error' : ''}`}
        value={text}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        aria-invalid={bad || undefined}
        title={bad ? problem : undefined}
        onFocus={() => { focused.current = true }}
        onChange={onType}
        onBlur={onBlur}
        {...rest}
      />
      <button
        type="button"
        className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-slate-400 hover:text-slate-600 disabled:opacity-40"
        aria-label="Open calendar"
        disabled={disabled}
        onClick={openPicker}
      >
        <Calendar className="h-4 w-4" />
      </button>
      {/* the browser's calendar, kept only for its picker; its own display is never shown */}
      <input
        ref={pickerRef}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        className="pointer-events-none absolute bottom-0 right-3 h-px w-px opacity-0"
        value={iso}
        min={min || undefined}
        max={max || undefined}
        disabled={disabled}
        onChange={(e) => { if (e.target.value) { setBad(false); emit(e.target.value) } }}
      />
      {bad && <p className="mt-0.5 text-xs text-red-600" role="alert">{problem}</p>}
    </div>
  )
}
