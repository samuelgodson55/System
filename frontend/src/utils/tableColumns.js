/**
 * Make an export follow the columns the person chose with "Show columns" on screen.
 *
 *   keyOf(header)  -> the picker key of an export column (e.g. 'Department' -> 'dept'), or undefined for a column that
 *                     has no switch on screen (SKU, Unit, Entry …): those are always exported.
 *   show(key)      -> from useColumnChoice: is that column switched on?
 *
 * A column is dropped only when the person switched its key off, so with nothing hidden an export is exactly what it
 * was before. Pure functions: the same input always gives the same output.
 */
const keep = (header, keyOf, show) => {
  const k = keyOf(header)
  return !k || show(k)
}

/** Header list + rows of arrays (PDF / Excel report layout). */
export function keepShown(headers, rows, keyOf, show) {
  const idx = headers.map((h, i) => (keep(h, keyOf, show) ? i : -1)).filter((i) => i >= 0)
  return { headers: idx.map((i) => headers[i]), rows: rows.map((r) => idx.map((i) => r[i])) }
}

/** Rows of objects (CSV / Excel table layout). */
export function keepShownObjects(data, keyOf, show) {
  if (!data.length) return data
  const names = Object.keys(data[0]).filter((h) => keep(h, keyOf, show))
  return data.map((r) => Object.fromEntries(names.map((h) => [h, r[h]])))
}

/** keyOf from a { header: key } table. */
export const keyMap = (map) => (header) => map[header]
