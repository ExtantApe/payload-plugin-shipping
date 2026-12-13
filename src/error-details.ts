export const safeCode = (value: unknown): string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(value) ? value : 'unknown'

export function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown'
  const prototype = Object.getPrototypeOf(error)
  const constructor = prototype && Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value
  return safeCode(typeof constructor === 'function' ? Object.getOwnPropertyDescriptor(constructor, 'name')?.value : undefined)
}
