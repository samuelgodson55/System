import { Children, cloneElement, isValidElement, useId } from 'react'
import { AlertCircle, AlertTriangle } from 'lucide-react'

/**
 * A labelled form field with its message right beside it (not in a pop-up bubble or an alert box).
 *
 *   <Field label="Quantity" error={errors.qty} warning="Leaves 2 pc, below the reorder level" hint="In packs" required>
 *     <input className="input" value={…} onChange={…} />
 *   </Field>
 *
 *  - `error`   red, must be fixed. Wins over `warning` / `hint`. Marks the input aria-invalid.
 *  - `warning` amber, the form can still be saved.
 *  - `hint`    grey helper text, shown when there is nothing to complain about.
 *  - `action`  optional small button after the message, e.g. { label: 'Use 12', onClick }.
 * The single child receives the id / aria-* attributes and the red or amber outline. For a custom control that
 * is not a plain input, pass `bare` and wire `id` / aria-describedby yourself (Field gives them via render-prop:
 * children can be a function receiving { id, describedBy, invalid }).
 */
export default function Field({
  label,
  error,
  warning,
  hint,
  action,
  required = false,
  optional = false,
  htmlFor,
  className = '',
  labelClassName = '',
  children,
}) {
  const autoId = useId()
  const id = htmlFor || `f${autoId.replace(/:/g, '')}`
  const msgId = `${id}-msg`
  const message = error || warning || hint
  const describedBy = message ? msgId : undefined
  const invalid = !!error

  let control
  if (typeof children === 'function') {
    control = children({ id, describedBy, invalid })
  } else {
    const only = Children.only(children)
    control = isValidElement(only)
      ? cloneElement(only, {
          id: only.props.id || id,
          'aria-invalid': invalid || undefined,
          'aria-describedby': [only.props['aria-describedby'], describedBy].filter(Boolean).join(' ') || undefined,
          // a custom control (Select, UnitSelect…) falls back to the .input look when no className was given
          className:
            [only.props.className ?? (typeof only.type === 'string' ? '' : 'input'), error ? 'input-error' : warning ? 'input-warning' : '']
              .filter(Boolean)
              .join(' ') || undefined,
        })
      : only
  }

  return (
    <div className={className}>
      {label && (
        <label htmlFor={isValidElement(children) ? children.props.id || id : id} className={`mb-1 block text-sm font-medium ${labelClassName}`}>
          {label}
          {required && <span className="ml-0.5 text-red-500" aria-hidden="true">*</span>}
          {optional && <span className="ml-1 font-normal text-slate-400">(optional)</span>}
        </label>
      )}
      {control}
      {message && (
        <p
          id={msgId}
          role={error ? 'alert' : undefined}
          className={`mt-1 flex items-start gap-1.5 text-xs ${error ? 'text-red-600' : warning ? 'text-amber-700' : 'text-slate-500'}`}
        >
          {error && <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
          {!error && warning && <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
          <span className="min-w-0 flex-1">
            {message}
            {action && (error || warning) && (
              <>
                {' '}
                <button type="button" onClick={action.onClick} className="font-semibold underline hover:no-underline">
                  {action.label}
                </button>
              </>
            )}
          </span>
        </p>
      )}
    </div>
  )
}
