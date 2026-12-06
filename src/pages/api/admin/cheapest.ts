import { NextApiRequest, NextApiResponse } from 'next'
import { Prisma } from '@prisma/client'

import { prisma } from '@/lib/prisma'
import { allowMethods, requireAdmin } from '@/lib/server/adminAuth'
import { intParam, ParamError } from '@/lib/server/params'

interface CheapestRow {
  id: string
  externalId: string
  displayName: string
  referenceFormat: string | null
  image: string | null
  unitPrice: number
  bulkPrice: number
  recordedAt: Date
}

/**
 * GET /api/admin/cheapest?query=leche&sort=bulk|unit&limit=10&format=L
 * Products matching `query`, cheapest first. sort=bulk (default) orders by
 * price per reference unit (bulkPrice per kg / L / ud, see referenceFormat);
 * sort=unit orders by the shelf price. `format` keeps only one referenceFormat
 * so kg and L are not mixed.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (!allowMethods(req, res, ['GET'])) return
  if (!requireAdmin(req, res)) return

  const { query, sort = 'bulk', format } = req.query

  if (typeof query !== 'string' || !query.trim()) {
    return res.status(400).json({ error: 'query is required' })
  }
  if (sort !== 'bulk' && sort !== 'unit') {
    return res.status(400).json({ error: 'sort must be bulk or unit' })
  }
  if (format !== undefined && typeof format !== 'string') {
    return res.status(400).json({ error: 'format must be a string' })
  }

  let limit: number
  try {
    limit = intParam(req.query.limit, 'limit', { def: 10, min: 1, max: 50 })
  } catch (error) {
    if (error instanceof ParamError) {
      return res.status(400).json({ error: error.message })
    }
    throw error
  }

  const q = query.trim().slice(0, 100)
  const orderColumn =
    sort === 'unit' ? Prisma.sql`ph."unitPrice"` : Prisma.sql`ph."bulkPrice"`
  const formatFilter = format
    ? Prisma.sql`AND LOWER(p."referenceFormat") = LOWER(${format})`
    : Prisma.empty

  try {
    const rows = await prisma.$queryRaw<CheapestRow[]>`
      SELECT
        p."id", p."externalId", p."displayName", p."referenceFormat", p."image",
        ph."unitPrice", ph."bulkPrice", ph."recordedAt"
      FROM "Product" p
      JOIN LATERAL (
        SELECT "unitPrice", "bulkPrice", "recordedAt"
        FROM "PriceHistory"
        WHERE "productId" = p."id"
        ORDER BY "recordedAt" DESC
        LIMIT 1
      ) ph ON TRUE
      WHERE p."deletedAt" IS NULL
        AND (
          p."searchvector" @@ websearch_to_tsquery('spanish', ${q})
          OR p."displayName" ILIKE ${'%' + q + '%'}
        )
        AND ${orderColumn} > 0
        ${formatFilter}
      ORDER BY ${orderColumn} ASC, ph."unitPrice" ASC
      LIMIT ${limit}
    `

    return res.status(200).json({
      query: q,
      sort,
      results: rows.map((row) => ({
        id: row.id,
        externalId: row.externalId,
        displayName: row.displayName,
        referenceFormat: row.referenceFormat,
        image: row.image,
        unitPrice: row.unitPrice,
        bulkPrice: row.bulkPrice,
        recordedAt: row.recordedAt
      }))
    })
  } catch (error) {
    console.error('Error getting cheapest products:', error)
    return res.status(500).json({ error: 'Internal server error' })
  }
}
