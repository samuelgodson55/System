import { query } from '../db/pool.js'

// Looking a name up in pg_timezone_names makes PostgreSQL read its whole time zone catalogue each time,
// and a zone that exists stays valid, so remember the ones already confirmed.
const known = new Set(['UTC'])

export async function isTimeZone(name) {
  if (known.has(name)) return true
  const { rows } = await query('SELECT 1 FROM pg_timezone_names WHERE name = $1', [name])
  if (!rows.length) return false
  if (known.size >= 500) known.clear()
  known.add(name)
  return true
}
