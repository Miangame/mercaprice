import { NextApiRequest, NextApiResponse } from 'next'

import { prisma } from '@/lib/prisma'
import { allowMethods, requireAdmin } from '@/lib/server/adminAuth'
import { isUuid, round2 } from '@/lib/server/params'

const findProduct = (key: string) =>
  prisma.product.findFirst({
    where: isUuid(key)
      ? { OR: [{ id: key }, { externalId: key }] }
      : { externalId: key },
    select: { id: true }
  })

/**
 * GET    /api/admin/watchlist                 list, with belowTarget flags
 * POST   /api/admin/watchlist                 { productId, targetPrice } (upsert)
 * DELETE /api/admin/watchlist?productId=...   (or JSON body { productId })
 * productId accepts Product.id (UUID) or the Mercadona externalId.
 * Prices compared are unit (shelf) prices.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (!allowMethods(req, res, ['GET', 'POST', 'DELETE'])) return
  if (!requireAdmin(req, res)) return

  try {
    if (req.method === 'GET') {
      const items = await prisma.watchlistItem.findMany({
        orderBy: { createdAt: 'desc' },
        include: {
          product: {
            select: {
              id: true,
              externalId: true,
              displayName: true,
              referenceFormat: true,
              image: true,
              deletedAt: true,
              priceHistory: { orderBy: { recordedAt: 'desc' }, take: 1 }
            }
          }
        }
      })

      const result = items.map((item) => {
        const last = item.product.priceHistory[0]
        const currentPrice = last?.unitPrice ?? null
        return {
          id: item.id,
          productId: item.productId,
          externalId: item.product.externalId,
          displayName: item.product.displayName,
          referenceFormat: item.product.referenceFormat,
          image: item.product.image,
          deleted: item.product.deletedAt !== null,
          targetPrice: item.targetPrice,
          currentPrice,
          currentBulkPrice: last?.bulkPrice ?? null,
          priceRecordedAt: last?.recordedAt ?? null,
          belowTarget:
            currentPrice !== null && currentPrice <= item.targetPrice,
          difference:
            currentPrice === null
              ? null
              : round2(currentPrice - item.targetPrice),
          createdAt: item.createdAt
        }
      })

      result.sort((a, b) => Number(b.belowTarget) - Number(a.belowTarget))

      return res.status(200).json({
        items: result,
        belowTargetCount: result.filter((item) => item.belowTarget).length
      })
    }

    if (req.method === 'POST') {
      const { productId, targetPrice } = req.body ?? {}

      if (typeof productId !== 'string' || !productId) {
        return res.status(400).json({ error: 'productId is required' })
      }
      if (
        typeof targetPrice !== 'number' ||
        !Number.isFinite(targetPrice) ||
        targetPrice <= 0
      ) {
        return res
          .status(400)
          .json({ error: 'targetPrice must be a positive number' })
      }

      const product = await findProduct(productId)
      if (!product) {
        return res.status(404).json({ error: 'Product not found' })
      }

      const existing = await prisma.watchlistItem.findUnique({
        where: { productId: product.id }
      })

      const item = await prisma.watchlistItem.upsert({
        where: { productId: product.id },
        create: { productId: product.id, targetPrice },
        update: { targetPrice }
      })

      return res.status(existing ? 200 : 201).json({
        item,
        created: !existing
      })
    }

    // DELETE
    const raw = req.query.productId ?? req.body?.productId
    if (typeof raw !== 'string' || !raw) {
      return res.status(400).json({ error: 'productId is required' })
    }

    const product = await findProduct(raw)
    const deleted = product
      ? await prisma.watchlistItem.deleteMany({
          where: { productId: product.id }
        })
      : { count: 0 }

    if (deleted.count === 0) {
      return res.status(404).json({ error: 'Not in watchlist' })
    }

    return res.status(200).json({ deleted: true, productId: product!.id })
  } catch (error) {
    console.error('Error handling watchlist:', error)
    return res.status(500).json({ error: 'Internal server error' })
  }
}
