import { NextApiRequest, NextApiResponse } from 'next'

import { allowMethods, requireAdmin } from '@/lib/server/adminAuth'
import { intParam, ParamError } from '@/lib/server/params'
import {
  getActiveLock,
  getLastRunStatus,
  getLatestLog,
  isRunning
} from '@/lib/server/scraper'

/**
 * GET /api/admin/scraper/status?lines=50
 * Whether a run is alive, the progress/result of the last run and the tail of
 * the newest load-data-*.log.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (!allowMethods(req, res, ['GET'])) return
  if (!requireAdmin(req, res)) return

  let lines: number
  try {
    lines = intParam(req.query.lines, 'lines', { def: 50, min: 0, max: 500 })
  } catch (error) {
    if (error instanceof ParamError) {
      return res.status(400).json({ error: error.message })
    }
    throw error
  }

  try {
    const lastRun = getLastRunStatus()
    const log = lines > 0 ? getLatestLog(lines) : null

    return res.status(200).json({
      running: isRunning(),
      lock: getActiveLock(),
      lastRun: lastRun && {
        ...lastRun,
        durationSec:
          lastRun.startedAt && (lastRun.finishedAt || lastRun.updatedAt)
            ? Math.round(
                (new Date(
                  (lastRun.finishedAt || lastRun.updatedAt) as string
                ).getTime() -
                  new Date(lastRun.startedAt).getTime()) /
                  1000
              )
            : null
      },
      log
    })
  } catch (error) {
    console.error('Error reading scraper status:', error)
    return res.status(500).json({ error: 'Internal server error' })
  }
}
