/**
 * Short-lived, per-site locks that serialise the few operations which must never interleave even though they touch
 * different rows. Postgres releases them by itself at COMMIT / ROLLBACK, so nothing can leave one behind.
 */

export const NS_UNITS_AND_COUNTS = 1432001

/** The same text for the same site whatever the letter case of the id, so every caller derives the same lock. */
export const siteLockKey = (siteId) => String(siteId).toLowerCase()

/**
 * Starting a stock count copies every item's stock and unit label into the count; converting an item to a new base unit
 * rewrites exactly those numbers and refuses while a count exists. Both take this lock first, so whichever comes second sees
 * the other one's committed result instead of a half-way view of it. Always take it BEFORE any row lock (items) to keep one
 * lock order everywhere.
 */
export async function lockUnitsAndCounts(client, siteId) {
  await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))', [NS_UNITS_AND_COUNTS, siteLockKey(siteId)])
}
