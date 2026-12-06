import { NextApiRequest, NextApiResponse } from 'next'

import { allowMethods, requireAdmin } from '@/lib/server/adminAuth'
import { getActiveLock, isRunning, launchScraper } from '@/lib/server/scraper'

/**
 * POST /api/admin/scraper/run
 * Starts the scraper in the background. 409 if a run is already alive
 * (cron or a previous call).
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (!allowMethods(req, res, ['POST'])) return
  if (!requireAdmin(req, res)) return

  if (isRunning()) {
    return res.status(409).json({
      error: 'Scraper already running',
      lock: getActiveLock()
    })
  }

  try {
    launchScraper()
    return res.status(202).json({
      started: true,
      startedAt: new Date().toISOString(),
      statusUrl: '/api/admin/scraper/status'
    })
  } catch (error) {
    console.error('Error launching scraper:', error)
    return res.status(500).json({ error: 'Could not start scraper' })
  }
}
