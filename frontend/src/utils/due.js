import { formatDateText } from './dateInput'

export const DUE_CHANGED = 'due-dates-changed'

export const BAD_DUE_DATE = 'Check the “Return by” date: use a real date that is not before the issue, or clear the box.'

/** The date box reports '' for text it can't accept, so typed-but-unusable text must stop the save, not be dropped. */
export const hasBadDueDate = (value, scope) => !value && !!document.querySelector(`input[data-due-date="${scope}"]`)?.value.trim()

export function dueText({ days, dueDate }) {
  if (days < 0) return `Overdue by ${-days} day${days === -1 ? '' : 's'} (${formatDateText(dueDate)})`
  if (days === 0) return 'Due today'
  if (days === 1) return 'Due tomorrow'
  return `Due ${formatDateText(dueDate)}`
}
