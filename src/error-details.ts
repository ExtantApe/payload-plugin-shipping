const pluginCodes = new Set([
  'BAD_QUOTE', 'BAD_REPLY', 'BUY_IN_PROGRESS', 'HTTP_ERROR', 'MAYBE_BOUGHT', 'MAYBE_REFUNDED',
  'NETWORK', 'NOT_CLAIMED', 'NO_KEY', 'NO_RATE', 'NO_WEIGHT', 'REFUSED', 'TIMEOUT', 'USPS_ONLY',
])

export const isCarrierCode = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 60 && /^[A-Za-z0-9_-]{1,30}(\.[A-Za-z0-9_-]{1,30}){0,3}$/.test(value)

export function carrierCode(value: unknown): string | undefined {
  if (!isCarrierCode(value)) return undefined
  return pluginCodes.has(value.toUpperCase()) ? 'CARRIER_' + value : value
}

export const safeCode = (value: unknown): string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(value) ? value : 'unknown'

export function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown'
  const prototype = Object.getPrototypeOf(error)
  const constructor = prototype && Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value
  return safeCode(typeof constructor === 'function' ? Object.getOwnPropertyDescriptor(constructor, 'name')?.value : undefined)
}
