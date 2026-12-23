import { periodLabel } from './eventPeriod.js'

/**
 * What stock was issued for, in words, for notices: "site use", or "event: Gala night (Set-up)".
 * Take the values from what was SENT (not from the form, which is cleared as soon as a save starts).
 */
export function purposeText(source, eventName, phase) {
  if (source !== 'event') return 'site use'
  const period = phase ? periodLabel(phase) : ''
  return `${eventName ? `event: ${eventName}` : 'an event'}${period ? ` (${period})` : ''}`
}
