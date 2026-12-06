import { prisma } from '@/lib/prisma'
import { MERCADONA_PRODUCTS_API_URL } from '@/constants/urls'
import { OriginalProduct } from '@/types/OriginalProduct'

export interface StoredProductState {
  id: string
  displayName: string
  image: string | null
  unitPrice: number | null
  bulkPrice: number | null
}

export interface SyncResult {
  priceUpdated: boolean
  nameUpdated: boolean
  imageUpdated: boolean
}

export const pickImage = (product: OriginalProduct): string | null =>
  product.photos?.[0]?.regular || product.thumbnail || null

/**
 * Brings the stored product in line with the data Mercadona returns for it:
 * a new PriceHistory row when the price changed, and the name or image when
 * they changed. Same rules as the daily scraper.
 */
export const applyProductUpdate = async (
  stored: StoredProductState,
  current: OriginalProduct
): Promise<SyncResult> => {
  const result: SyncResult = {
    priceUpdated: false,
    nameUpdated: false,
    imageUpdated: false
  }

  const currentUnitPrice = parseFloat(
    current.price_instructions?.unit_price || '0'
  )
  const currentBulkPrice = parseFloat(
    current.price_instructions?.bulk_price || '0'
  )

  if (
    stored.unitPrice !== currentUnitPrice ||
    stored.bulkPrice !== currentBulkPrice
  ) {
    await prisma.priceHistory.create({
      data: {
        productId: stored.id,
        unitPrice: currentUnitPrice,
        bulkPrice: currentBulkPrice
      }
    })
    result.priceUpdated = true
  }

  const data: { displayName?: string; image?: string } = {}

  if (current.display_name && stored.displayName !== current.display_name) {
    data.displayName = current.display_name
    result.nameUpdated = true
  }

  const image = pickImage(current)
  if (image && stored.image !== image) {
    data.image = image
    result.imageUpdated = true
  }

  if (Object.keys(data).length > 0) {
    await prisma.product.update({ where: { id: stored.id }, data })
  }

  return result
}

export const getStoredProductState = async (
  id: string
): Promise<(StoredProductState & { externalId: string }) | null> => {
  const product = await prisma.product.findUnique({
    where: { id, deletedAt: null },
    include: { priceHistory: { orderBy: { recordedAt: 'desc' }, take: 1 } }
  })

  if (!product) return null

  const last = product.priceHistory[0]

  return {
    id: product.id,
    externalId: product.externalId,
    displayName: product.displayName,
    image: product.image,
    unitPrice: last?.unitPrice ?? null,
    bulkPrice: last?.bulkPrice ?? null
  }
}

export const fetchMercadonaProduct = async (
  externalId: string
): Promise<OriginalProduct | null> => {
  const response = await fetch(
    `${MERCADONA_PRODUCTS_API_URL}/${encodeURIComponent(externalId)}`,
    {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(10_000)
    }
  )

  if (!response.ok) return null

  return (await response.json()) as OriginalProduct
}
