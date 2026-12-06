export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID_RE.test(value)

export class ParamError extends Error {}

/** Parses an optional integer query param, throwing ParamError when invalid. */
export const intParam = (
  value: string | string[] | undefined,
  name: string,
  { def, min, max }: { def: number; min: number; max: number }
): number => {
  if (value === undefined || value === '') return def
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new ParamError(`${name} must be an integer`)
  }
  const n = Number(value)
  if (n < min || n > max) {
    throw new ParamError(`${name} must be between ${min} and ${max}`)
  }
  return n
}

export const round2 = (n: number) => Math.round(n * 100) / 100
