import { Router } from 'express'
import { query, withTransaction } from '../db/pool.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { recordAudit, diffFields } from '../services/audit.js'
import { DUE_SOON_KEY, MAX_DUE_SOON_DAYS, getDueSoonDays, parseDueSoonDays } from '../services/dueDates.js'

const router = Router()

const KEYS = { companyName: 'company_name', siteLocation: 'site_location' }
const LIMITS = { companyName: 120, siteLocation: 200 }

async function readBranding(db = { query }) {
  const { rows } = await db.query(
    'SELECT key, value FROM app_settings WHERE key = ANY($1)',
    [Object.values(KEYS)]
  )
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]))
  return {
    companyName: map[KEYS.companyName] || '',
    siteLocation: map[KEYS.siteLocation] || '',
  }
}

// Public on purpose: the login page shows the company name before anyone is signed in.
router.get('/branding', async (_req, res) => {
  try {
    res.json(await readBranding())
  } catch (e) {
    console.error(e)
    // Branding is cosmetic; never block the app because of it
    res.json({ companyName: '', siteLocation: '' })
  }
})

router.put('/branding', authenticate, requireAdmin, async (req, res) => {
  try {
    const body = req.body || {}
    const updates = []
    for (const field of Object.keys(KEYS)) {
      if (body[field] === undefined) continue
      const value = String(body[field] ?? '').replace(/\s+/g, ' ').trim()
      if (value.length > LIMITS[field]) {
        return res.status(400).json({ error: `${field === 'companyName' ? 'Company name' : 'Site location'} must be ${LIMITS[field]} characters or fewer` })
      }
      updates.push([KEYS[field], value])
    }
    await withTransaction(async (client) => {
      const before = await readBranding(client)
      for (const [key, value] of updates) {
        await client.query(
          `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          [key, value]
        )
      }
      const changes = diffFields(before, await readBranding(client), ['companyName', 'siteLocation'], {
        companyName: 'Company name', siteLocation: 'Site location',
      })
      if (Object.keys(changes).length) {
        await recordAudit(client, req, {
          action: 'settings.branding_updated', entityType: 'settings', entityLabel: 'Company branding',
          summary: `Changed the company branding (${Object.keys(changes).join(', ').toLowerCase()})`,
          changes,
        })
      }
    })
    res.json(await readBranding())
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to save branding' })
  }
})

// how many days ahead counts as "due soon" (one figure for the whole company)
router.get('/reminders', authenticate, async (_req, res) => {
  try {
    res.json({ dueSoonDays: await getDueSoonDays({ query }) })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to load reminder settings' })
  }
})

router.put('/reminders', authenticate, requireAdmin, async (req, res) => {
  try {
    const days = parseDueSoonDays(req.body?.dueSoonDays)
    if (days === null) return res.status(400).json({ error: `Enter a whole number of days from 0 to ${MAX_DUE_SOON_DAYS}` })
    await withTransaction(async (client) => {
      const before = { dueSoonDays: await getDueSoonDays(client) }
      await client.query(
        `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [DUE_SOON_KEY, String(days)]
      )
      const changes = diffFields(before, { dueSoonDays: days }, ['dueSoonDays'], { dueSoonDays: 'Due soon (days)' })
      if (Object.keys(changes).length) {
        await recordAudit(client, req, {
          action: 'settings.reminders_updated', entityType: 'settings', entityLabel: 'Return reminders',
          summary: `Set “due soon” to ${days} day${days === 1 ? '' : 's'} before the return date`,
          changes,
        })
      }
    })
    res.json({ dueSoonDays: days })
  } catch (e) {
    console.error(e)
    res.status(500).json({ error: 'Failed to save reminder settings' })
  }
})

export default router
