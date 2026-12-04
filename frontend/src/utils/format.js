import { format, parseISO } from 'date-fns'

export function formatDate(dateStr) {
  if (!dateStr) return '—'
  try {
    return format(parseISO(dateStr), 'MMM d, yyyy')
  } catch {
    return dateStr
  }
}

export function formatDateTime(dateStr) {
  if (!dateStr) return '—'
  try {
    return format(parseISO(dateStr), 'MMM d, yyyy HH:mm')
  } catch {
    return dateStr
  }
}

export function formatQuantity(qty, unitAbbr) {
  if (qty == null) return '—'
  const formatted = Number.isInteger(qty) ? qty : qty.toFixed(2)
  return unitAbbr ? `${formatted} ${unitAbbr}` : String(formatted)
}

/** "5 × Drill", "2 pk × A4 Paper": a quantity in front of the item, as shown in confirmation notices. */
export function lineLabel(qty, unitAbbr, name) {
  const n = Number.isInteger(qty) ? qty : Math.round(qty * 10000) / 10000
  const unit = unitAbbr && !['pc', 'pcs', 'piece', 'pieces'].includes(String(unitAbbr).toLowerCase()) ? ` ${unitAbbr}` : ''
  return `${n}${unit} × ${name}`
}
