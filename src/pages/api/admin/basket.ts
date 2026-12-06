import { NextApiRequest, NextApiResponse } from 'next'

import { prisma } from '@/lib/prisma'
import { allowMethods, requireAdmin } from '@/lib/server/adminAuth'
import { isUuid, round2 } from '@/lib/server/params'

const MAX_ITEMS = 100
const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/**
 * POST /api/admin/basket  { "ids": ["<Product.id or externalId>", ...], "weeks": 12 }
 * Current cost of the basket (unit/shelf price) and its cost at the end of
 * each of the last `weeks` weeks. Repeating an id counts it twice.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (!allowMethods(req, res, ['POST'])) return
  if (!requireAdmin(req, res)) return

  const { ids, weeks: weeksRaw = 12 } = req.body ?? {}

  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > MAX_ITEMS ||
    !ids.every(
      (id) => typeof id === 'string' && id.length > 0 && id.length < 64
    )
  ) {
    return res.status(400).json({
      error: `ids must be a non-empty array of up to ${MAX_ITEMS} product ids`
    })
  }

  const weeks = Number(weeksRaw)
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 52) {
    return res.status(400).json({ error: 'weeks must be between 1 and 52' })
  }

  const quantities = new Map<string, number>()
  for (const id of ids as string[]) {
    quantities.set(id, (quantities.get(id) ?? 0) + 1)
  }
  const keys = [...quantities.keys()]
  const uuids = keys.filter(isUuid)

  try {
    const products = await prisma.product.findMany({
      where: {
        OR: [{ id: { in: uuids } }, { externalId: { in: keys } }]
      },
      select: {
        id: true,
        externalId: true,
        displayName: true,
        referenceFormat: true,
        deletedAt: true,
        priceHistory: {
          select: { unitPrice: true, bulkPrice: true, recordedAt: true },
          orderBy: { recordedAt: 'asc' }
        }
      }
    })

    const byKey = new Map<string, (typeof products)[number]>()
    for (const product of products) {
      byKey.set(product.id, product)
      byKey.set(product.externalId, product)
    }

    const missing: string[] = []
    const lines: { product: (typeof products)[number]; quantity: number }[] = []
    const seen = new Map<string, number>() // product.id -> index in lines
    for (const key of keys) {
      const product = byKey.get(key)
      if (!product) {
        missing.push(key)
        continue
      }
      const quantity = quantities.get(key) ?? 1
      const index = seen.get(product.id)
      if (index !== undefined) {
        lines[index].quantity += quantity
      } else {
        seen.set(product.id, lines.length)
        lines.push({ product, quantity })
      }
    }

    const priceAt = (
      history: (typeof products)[number]['priceHistory'],
      at: number
    ) => {
      let price: number | null = null
      for (const entry of history) {
        if (entry.recordedAt.getTime() > at) break
        price = entry.unitPrice
      }
      return price
    }

    const now = Date.now()

    const items = lines.map(({ product, quantity }) => {
      const last = product.priceHistory[product.priceHistory.length - 1]
      const unitPrice = last?.unitPrice ?? null
      return {
        id: product.id,
        externalId: product.externalId,
        displayName: product.displayName,
        referenceFormat: product.referenceFormat,
        deleted: product.deletedAt !== null,
        quantity,
        unitPrice,
        bulkPrice: last?.bulkPrice ?? null,
        subtotal: unitPrice === null ? null : round2(unitPrice * quantity),
        priceRecordedAt: last?.recordedAt ?? null
      }
    })

    const total = round2(
      items.reduce((sum, item) => sum + (item.subtotal ?? 0), 0)
    )

    const weekly = []
    for (let i = weeks - 1; i >= 0; i--) {
      const at = now - i * WEEK_MS
      let weekTotal = 0
      let priced = 0
      for (const { product, quantity } of lines) {
        const price = priceAt(product.priceHistory, at)
        if (price !== null) {
          weekTotal += price * quantity
          priced++
        }
      }
      weekly.push({
        weekEnding: new Date(at).toISOString(),
        total: round2(weekTotal),
        complete: priced === lines.length
      })
    }

    const first = weekly[0]?.total ?? 0
    return res.status(200).json({
      total,
      currency: 'EUR',
      items,
      missing,
      weekly,
      changeOverPeriod: round2(total - first),
      changeOverPeriodPercent:
        first > 0 ? round2(((total - first) / first) * 100) : null
    })
  } catch (error) {
    console.error('Error computing basket:', error)
    return res.status(500).json({ error: 'Internal server error' })
  }
}
