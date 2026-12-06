import { NextApiRequest, NextApiResponse } from 'next'
import { Prisma } from '@prisma/client'

import { prisma } from '@/lib/prisma'
import { allowMethods, requireAdmin } from '@/lib/server/adminAuth'
import { intParam, ParamError, round2 } from '@/lib/server/params'

interface ChangeRow {
  id: string
  externalId: string
  displayName: string
  referenceFormat: string | null
  image: string | null
  previousPrice: number
  currentPrice: number
  previousBulkPrice: number
  currentBulkPrice: number
  previousAt: Date
  changedAt: Date
}

/**
 * GET /api/admin/changes?days=7&limit=20&direction=up|down
 * Biggest unit-price changes: products whose latest price was recorded in the
 * last `days` days, compared with the price they had `days` days ago.
 * Sorted by relative change (%), largest first.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (!allowMethods(req, res, ['GET'])) return
  if (!requireAdmin(req, res)) return

  let days: number, limit: number
  try {
    days = intParam(req.query.days, 'days', { def: 7, min: 1, max: 365 })
    limit = intParam(req.query.limit, 'limit', { def: 20, min: 1, max: 100 })
  } catch (error) {
    if (error instanceof ParamError) {
      return res.status(400).json({ error: error.message })
    }
    throw error
  }

  const { direction } = req.query
  if (
    direction !== undefined &&
    direction !== 'up' &&
    direction !== 'down' &&
    direction !== ''
  ) {
    return res.status(400).json({ error: 'direction must be up or down' })
  }

  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)

  const pct = Prisma.sql`(l."unitPrice" - prev."unitPrice") / prev."unitPrice"`
  const directionFilter =
    direction === 'up'
      ? Prisma.sql`AND l."unitPrice" > prev."unitPrice"`
      : direction === 'down'
        ? Prisma.sql`AND l."unitPrice" < prev."unitPrice"`
        : Prisma.empty
  const order =
    direction === 'up'
      ? Prisma.sql`${pct} DESC`
      : direction === 'down'
        ? Prisma.sql`${pct} ASC`
        : Prisma.sql`ABS(${pct}) DESC`

  try {
    const rows = await prisma.$queryRaw<ChangeRow[]>`
      WITH latest AS (
        SELECT DISTINCT ON ("productId")
          "productId", "unitPrice", "bulkPrice", "recordedAt"
        FROM "PriceHistory"
        WHERE "recordedAt" > ${since}
        ORDER BY "productId", "recordedAt" DESC
      ),
      prev AS (
        SELECT DISTINCT ON (ph."productId")
          ph."productId", ph."unitPrice", ph."bulkPrice", ph."recordedAt"
        FROM "PriceHistory" ph
        JOIN latest ON latest."productId" = ph."productId"
        WHERE ph."recordedAt" <= ${since}
        ORDER BY ph."productId", ph."recordedAt" DESC
      )
      SELECT
        p."id", p."externalId", p."displayName", p."referenceFormat", p."image",
        prev."unitPrice" AS "previousPrice",
        l."unitPrice" AS "currentPrice",
        prev."bulkPrice" AS "previousBulkPrice",
        l."bulkPrice" AS "currentBulkPrice",
        prev."recordedAt" AS "previousAt",
        l."recordedAt" AS "changedAt"
      FROM latest l
      JOIN prev ON prev."productId" = l."productId"
      JOIN "Product" p ON p."id" = l."productId"
      WHERE p."deletedAt" IS NULL
        AND prev."unitPrice" > 0
        AND l."unitPrice" > 0
        AND l."unitPrice" <> prev."unitPrice"
        ${directionFilter}
      ORDER BY ${order}
      LIMIT ${limit}
    `

    return res.status(200).json({
      days,
      direction: direction || 'any',
      since: since.toISOString(),
      changes: rows.map((row) => ({
        id: row.id,
        externalId: row.externalId,
        displayName: row.displayName,
        referenceFormat: row.referenceFormat,
        image: row.image,
        previousPrice: row.previousPrice,
        currentPrice: row.currentPrice,
        change: round2(row.currentPrice - row.previousPrice),
        changePercent: round2(
          ((row.currentPrice - row.previousPrice) / row.previousPrice) * 100
        ),
        previousBulkPrice: row.previousBulkPrice,
        currentBulkPrice: row.currentBulkPrice,
        previousAt: row.previousAt,
        changedAt: row.changedAt
      }))
    })
  } catch (error) {
    console.error('Error getting price changes:', error)
    return res.status(500).json({ error: 'Internal server error' })
  }
}
