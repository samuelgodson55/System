import { useCallback, useRef, useState } from 'react'

/**
 * Field-by-field error messages for a form, shown next to the field (see <Field>).
 *
 *   const { errors, formRef, fail, clear } = useFormErrors()
 *   <form ref={formRef} noValidate onSubmit={…}>
 *   …
 *   if (Object.keys(problems).length) return fail(problems)   // shows them all, focuses the first one
 *   <input onChange={(e) => { setX(e.target.value); clear('x') }} />   // a message goes as soon as it is being fixed
 *
 * noValidate switches off the browser's own pop-up bubbles, so every message looks and reads the same.
 */
export function useFormErrors() {
  const [errors, setErrors] = useState({})
  const formRef = useRef(null)

  const focusFirst = useCallback(() => {
    // wait for the messages to be on screen so the first invalid control can be found
    requestAnimationFrame(() => {
      const el = formRef.current?.querySelector('[aria-invalid="true"]')
      if (!el) return
      el.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
      el.focus?.({ preventScroll: true })
    })
  }, [])

  /** Show these messages ({ field: text }) and move to the first one. Always returns false (= "not saved"). */
  const fail = useCallback(
    (problems) => {
      setErrors(problems || {})
      if (problems && Object.keys(problems).length) focusFirst()
      return false
    },
    [focusFirst]
  )

  const clear = useCallback((...names) => {
    setErrors((cur) => {
      if (!names.length) return Object.keys(cur).length ? {} : cur
      if (!names.some((n) => n in cur)) return cur
      const next = { ...cur }
      for (const n of names) delete next[n]
      return next
    })
  }, [])

  return { errors, formRef, fail, clear, set: setErrors }
}
