import { NextApiRequest, NextApiResponse } from 'next'

import { OriginalProduct } from '@/types/OriginalProduct'
import { allowMethods, requireAdmin } from '@/lib/server/adminAuth'
import {
  applyProductUpdate,
  getStoredProductState
} from '@/lib/server/productSync'

/**
 * Admin-only: applies Mercadona product data to a stored product.
 * Body: { data: { id: <Product.id> }, originalData: <Mercadona product JSON> }
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse
) {
  if (!allowMethods(req, res, ['POST'])) return
  if (!requireAdmin(req, res)) return

  const body = req.body ?? {}
  const data: { id?: unknown } | undefined = body.data ?? body.product
  const currentData: OriginalProduct | undefined = body.originalData

  if (
    !data ||
    typeof data.id !== 'string' ||
    !currentData ||
    typeof currentData !== 'object' ||
    !currentData.price_instructions
  ) {
    return res.status(400).json({ error: 'Invalid data' })
  }

  try {
    const stored = await getStoredProductState(data.id)

    if (!stored) {
      return res.status(404).json({ error: 'Product not found' })
    }

    const result = await applyProductUpdate(stored, currentData)

    return res.status(200).json({ message: 'Product updated', ...result })
  } catch (error) {
    console.error('Error updating product:', error)
    return res.status(500).json({ error: 'Internal server error' })
  }
}
