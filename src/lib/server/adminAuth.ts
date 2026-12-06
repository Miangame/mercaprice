import { createHash, timingSafeEqual } from 'crypto'

import { NextApiRequest, NextApiResponse } from 'next'

const MIN_TOKEN_LENGTH = 32

const digest = (value: string) => createHash('sha256').update(value).digest()

/**
 * Compares two secrets in constant time. Both values are hashed first so the
 * comparison never leaks the length of the expected token.
 */
export const safeEqual = (provided: string, expected: string): boolean =>
  timingSafeEqual(digest(provided), digest(expected))

export const extractBearerToken = (
  header: string | string[] | undefined
): string | null => {
  if (typeof header !== 'string') return null
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match ? match[1].trim() : null
}

/**
 * Checks `Authorization: Bearer <ADMIN_TOKEN>`. Writes the error response and
 * returns false when the request is not authorised. Fails closed: if
 * ADMIN_TOKEN is missing or too short every request is rejected with 503.
 */
export const requireAdmin = (
  req: NextApiRequest,
  res: NextApiResponse
): boolean => {
  const expected = process.env.ADMIN_TOKEN

  if (!expected || expected.length < MIN_TOKEN_LENGTH) {
    res.status(503).json({ error: 'Admin API not configured' })
    return false
  }

  const provided = extractBearerToken(req.headers.authorization)

  if (!provided || !safeEqual(provided, expected)) {
    res.setHeader('WWW-Authenticate', 'Bearer')
    res.status(401).json({ error: 'Unauthorized' })
    return false
  }

  return true
}

/** Rejects the request with 405 unless its method is one of `methods`. */
export const allowMethods = (
  req: NextApiRequest,
  res: NextApiResponse,
  methods: string[]
): boolean => {
  if (!req.method || !methods.includes(req.method)) {
    res.setHeader('Allow', methods.join(', '))
    res.status(405).json({ error: 'Method not allowed' })
    return false
  }
  return true
}
