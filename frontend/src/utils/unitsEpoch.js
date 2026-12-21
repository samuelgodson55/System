// The "units version" a browser sends with its changes (see backend/src/services/unitsEpoch.js). Pure helpers, no browser APIs.

export const UNITS_CHANGED_EVENT = 'inventory:units-changed'
export const UNITS_CHANGED_CODE = 'UNITS_CHANGED'

/**
 * After this browser itself converted an item the server answers with the new version. If it is exactly one more than the one
 * this browser loaded with, nobody else converted anything in between, so the screen is still current and can adopt it.
 * Anything else (another administrator also converted, or no version known) means the data must be reloaded.
 * Returns { epoch, reload }.
 */
export function adoptEpoch(current, incoming) {
  if (incoming === undefined || incoming === null || incoming === '') return { epoch: current ?? null, reload: false }
  if (current === null || current === undefined) return { epoch: null, reload: false } // no guard in use: nothing to keep in step
  const cur = Number(current)
  const inc = Number(incoming)
  if (Number.isFinite(cur) && Number.isFinite(inc) && inc === cur + 1) return { epoch: String(incoming), reload: false }
  return { epoch: String(current), reload: true }
}

/** True for the answer the server gives a change sent from a screen that predates a unit conversion. */
export const isUnitsChanged = (status, data) => status === 409 && data?.code === UNITS_CHANGED_CODE
