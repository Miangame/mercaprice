import { NextApiRequest, NextApiResponse } from 'next'

import { allowMethods } from '@/lib/server/adminAuth'
import {
  applyProductUpdate,
  fetchMercadonaProduct,
  getStoredProductState
} from '@/lib/server/productSync'

/**
 * Public, but takes no data from the client: the server fetches the product
 * from Mercadona itself and stores any change. The product page calls it so
 * prices stay fresh between scraper runs. Each product is refreshed at most
 * once per REFRESH_INTERVAL_MS per server process.
 */
const REFRESH_INTERVAL_MS = 10 * 60 * 1000
const MAX_TRACKED = 5000
const lastRefresh = new Map<string, number>()

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (!allowMethods(req, res, ['POST'])) return

  const { id } = req.query

  if (typeof id !== 'string' || !UUID_RE.test(id)) {
    return res.status(400).json({ error: 'Invalid ID' })
  }

  const now = Date.now()
  const last = lastRefresh.get(id)
  if (last && now - last < REFRESH_INTERVAL_MS) {
    return res.status(200).json({ refreshed: false, reason: 'recent' })
  }

  if (lastRefresh.size >= MAX_TRACKED) lastRefresh.clear()
  lastRefresh.set(id, now)

  try {
    const stored = await getStoredProductState(id)
    if (!stored) {
      return res.status(404).json({ error: 'Product not found' })
    }

    const current = await fetchMercadonaProduct(stored.externalId)
    if (!current || !current.price_instructions) {
      return res.status(502).json({ error: 'Could not fetch product' })
    }

    const result = await applyProductUpdate(stored, current)

    return res.status(200).json({ refreshed: true, ...result })
  } catch (error) {
    lastRefresh.delete(id)
    console.error('Error refreshing product:', error)
    return res.status(500).json({ error: 'Internal server error' })
  }
}
